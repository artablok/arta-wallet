/**
 * Signing abstraction for SIGN_MODE_DIRECT.
 *
 * Two signer kinds:
 *  - mnemonic signers (BIP39 via @cosmjs) for pre-existing devnet accounts;
 *  - raw ephemeral signers for freshly generated synthetic accounts.
 *
 * Keys live in memory only; nothing here is persisted or logged.
 */

import { createHash } from "node:crypto";

import { Secp256k1, sha256 } from "@cosmjs/crypto";
import { fromBase64, toBech32 } from "@cosmjs/encoding";
import { DirectSecp256k1HdWallet, Registry, makeAuthInfoBytes, makeSignDoc } from "@cosmjs/proto-signing";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { SignDoc, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { Any } from "cosmjs-types/google/protobuf/any";

import type { FeeQuote, UnsignedTransfer } from "./adapter.js";
import { assertFeeDenom } from "./validate.js";

/** cosmos.tx.signing.v1beta1.SignMode.SIGN_MODE_DIRECT */
export const SIGN_MODE_DIRECT = 1;

export interface TxSigner {
  readonly address: string;
  /** Secp256k1 public key encoded as an Any for AuthInfo. */
  readonly pubkeyAny: Any;
  /** Compressed secp256k1 public key (33 bytes). */
  readonly pubkeyCompressed: Uint8Array;
  /** Returns the raw 64-byte fixed-length signature over the SignDoc bytes. */
  signDirect(signDoc: SignDoc): Promise<Uint8Array>;
}

export interface SignedTx {
  readonly txRaw: TxRaw;
  readonly txBytes: Uint8Array;
  readonly signDoc: SignDoc;
}

function secp256k1PubkeyAny(compressedPubkey: Uint8Array): Any {
  return Any.fromPartial({
    typeUrl: "/cosmos.crypto.secp256k1.PubKey",
    value: Uint8Array.from([0x0a, 0x21, ...compressedPubkey]),
  });
}

export async function createMnemonicSigner(mnemonic: string, bech32Prefix: string): Promise<TxSigner> {
  const wallet = await DirectSecp256k1HdWallet.fromMnemonic(mnemonic, { prefix: bech32Prefix });
  const [account] = await wallet.getAccounts();
  if (!account) throw new Error("mnemonic produced no accounts");
  const pubkeyBytes = account.pubkey;
  const pubkeyAny = secp256k1PubkeyAny(pubkeyBytes);
  return {
    address: account.address,
    pubkeyAny,
    pubkeyCompressed: pubkeyBytes,
    signDirect: async (signDoc: SignDoc): Promise<Uint8Array> => {
      const response = await wallet.signDirect(account.address, signDoc);
      return fromBase64(response.signature.signature);
    },
  };
}

export function createRawKeySigner(privkey: Uint8Array, bech32Prefix: string): TxSigner {
  if (privkey.length !== 32) {
    throw new Error(`secp256k1 private key must be 32 bytes, got ${privkey.length}`);
  }
  const pubkey = Secp256k1.makeKeypair(privkey).pubkey;
  const compressed = Secp256k1.compressPubkey(pubkey);
  const addressBytes = createHash("ripemd160")
    .update(createHash("sha256").update(compressed).digest())
    .digest();
  return {
    address: toBech32(bech32Prefix, new Uint8Array(addressBytes)),
    pubkeyAny: secp256k1PubkeyAny(compressed),
    pubkeyCompressed: compressed,
    signDirect: async (signDoc: SignDoc): Promise<Uint8Array> => {
      const hashed = sha256Digest(signDoc);
      const extended = await Secp256k1.createSignature(hashed, privkey);
      return new Uint8Array([...extended.r(32), ...extended.s(32)]);
    },
  };
}

function sha256Digest(signDoc: SignDoc): Uint8Array {
  return sha256(SignDoc.encode(signDoc).finish());
}

export function createEphemeralSigner(bech32Prefix: string): TxSigner {
  const privkey = new Uint8Array(32);
  crypto.getRandomValues(privkey);
  return createRawKeySigner(privkey, bech32Prefix);
}

export async function signDirectTransfer(params: {
  readonly unsigned: UnsignedTransfer;
  readonly fee: FeeQuote;
  readonly signer: TxSigner;
  readonly chainId: string;
  readonly messages: readonly EncodeObject[];
  readonly registry: Registry;
  readonly memo: string;
  readonly baseDenom: string;
}): Promise<SignedTx> {
  const { unsigned, fee, signer, chainId, messages, registry, memo, baseDenom } = params;
  assertFeeDenom(fee.feeDenom, baseDenom); // guard: reject any foreign fee denom

  const bodyBytes = registry.encodeTxBody({
    messages: [...messages],
    memo,
    timeoutHeight: 0n,
    extensionOptions: [],
    nonCriticalExtensionOptions: [],
  });

  const authInfoBytes = makeAuthInfoBytes(
    [{ pubkey: signer.pubkeyAny, sequence: unsigned.sequence }],
    [{ denom: fee.feeDenom, amount: fee.feeBase }],
    Number(fee.gasLimit),
    undefined,
    undefined,
    SIGN_MODE_DIRECT,
  );

  // chain_id and account_number are fields of the SignDoc itself.
  const signDoc = makeSignDoc(bodyBytes, authInfoBytes, chainId, unsigned.accountNumber);
  const signature = await signer.signDirect(signDoc);

  const txRaw = TxRaw.fromPartial({
    bodyBytes: signDoc.bodyBytes,
    authInfoBytes: signDoc.authInfoBytes,
    signatures: [signature],
  });
  return { txRaw, txBytes: TxRaw.encode(txRaw).finish(), signDoc };
}
