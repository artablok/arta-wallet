/**
 * ArtaQuantumDevnetAdapter — test-only adapter for the Arta Quantum
 * disposable devnet. Follows arta-quantum/docs/wallet-integration.md.
 *
 * No mainnet signing: the adapter pins the exact devnet chain ID and will
 * refuse to sign or broadcast against any other network.
 */

import { toBase64 } from "@cosmjs/encoding";
import { Registry } from "@cosmjs/proto-signing";
import type { EncodeObject } from "@cosmjs/proto-signing";
import type { OfflineDirectSigner } from "@cosmjs/proto-signing";
import { SigningStargateClient, StargateClient } from "@cosmjs/stargate";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";

import {
  BroadcastError,
  ConfirmationTimeoutError,
  SequenceMismatchError,
  WrongNetworkError,
  type AccountState,
  type BroadcastResult,
  type ChainMetadata,
  type Confirmation,
  type FeeQuote,
  type NetworkAdapter,
  type TransferParams,
  type UnsignedTransfer,
} from "./adapter.js";
import { assertFeeDenom, validateAmountBase, validateBech32Address, validateGasLimit } from "./validate.js";
import { createEphemeralSigner, signDirectTransfer, type TxSigner } from "./signer.js";

/** Gas price in milli-base-units per gas unit (0.057 uarta, devnet-measured). */
export const GAS_PRICE_MILLIBASE = 57n;
export const GAS_ADJUSTMENT_NUMERATOR = 13n;
export const GAS_ADJUSTMENT_DENOMINATOR = 10n;
/** Cosmos SDK ErrInvalidSequence — deliver-time sequence mismatch. */
export const SDK_CODE_INVALID_SEQUENCE = 32;

export const DEFAULT_GAS_PRICE_BASE = "0.057";

/** Format milli-base-units as a decimal string (57n -> "0.057"). */
export function millibaseToDecimal(millibase: bigint): string {
  const whole = millibase / 1000n;
  const frac = (millibase % 1000n).toString().padStart(3, "0").replace(/0+$/, "");
  return frac.length === 0 ? whole.toString() : `${whole.toString()}.${frac}`;
}

/** Pure fee quoting from simulated gas usage and the configured gas price. */
export function quoteFee(gasUsed: number | bigint, gasPriceMillibase: bigint): FeeQuote {
  const gasLimit =
    (BigInt(Math.ceil(Number(gasUsed))) * GAS_ADJUSTMENT_NUMERATOR) / GAS_ADJUSTMENT_DENOMINATOR + 1n;
  validateGasLimit(gasLimit);
  let feeBase = (gasLimit * gasPriceMillibase) / 1000n;
  if (feeBase === 0n) feeBase = 1n;
  return {
    gasLimit,
    feeBase: feeBase.toString(),
    gasPriceBase: millibaseToDecimal(gasPriceMillibase),
    feeDenom: DEVNET_BASE_DENOM,
  };
}

export interface ArtaQuantumAdapterOptions {
  /**
   * Only rpcUrl may be overridden. chainId, bech32Prefix, baseDenom,
   * displayDenom and decimals are devnet constants and cannot be changed:
   * this adapter must never sign or broadcast against another network.
   */
  readonly metadata?: { readonly rpcUrl?: string };
  readonly gasPriceMillibase?: bigint;
}

/** Chain identity pinned in code — never user-configurable. */
export interface ArtaChainIdentity {
  readonly chainId: string;
  readonly bech32Prefix: string;
  readonly baseDenom: string;
  readonly displayDenom: string;
  readonly decimals: number;
}

/** Constants pinned by the wallet-integration spec for the devnet. */
export const DEVNET_CHAIN_ID = "arta-quantum-devnet-1";
export const DEVNET_BECH32_PREFIX = "arta";
export const DEVNET_BASE_DENOM = "uarta";

export const DEVNET_IDENTITY: ArtaChainIdentity = {
  chainId: DEVNET_CHAIN_ID,
  bech32Prefix: DEVNET_BECH32_PREFIX,
  baseDenom: DEVNET_BASE_DENOM,
  displayDenom: "ARTA",
  decimals: 6,
};

/** Public testnet identity (owner decision, 2026-12-22). */
export const TESTNET_IDENTITY: ArtaChainIdentity = {
  chainId: "arta-quantum-testnet-1",
  bech32Prefix: DEVNET_BECH32_PREFIX,
  baseDenom: DEVNET_BASE_DENOM,
  displayDenom: "ARTA",
  decimals: 6,
};

export class DevnetIdentityError extends Error {
  constructor(field: string, value: string) {
    super(`refusing to override devnet constant ${field} with "${value}"; this adapter is devnet-only`);
    this.name = "DevnetIdentityError";
  }
}

export class ArtaQuantumDevnetAdapter implements NetworkAdapter {
  /** Subclasses (e.g. the public testnet adapter) pin a different identity. */
  protected static readonly identity: ArtaChainIdentity = DEVNET_IDENTITY;

  readonly metadata: ChainMetadata;
  private readonly gasPriceMillibase: bigint;
  private client: StargateClient | null = null;
  private simClients = new Map<string, SigningStargateClient>();
  private readonly registry = new Registry();
  /** Freshly generated synthetic accounts (see integration flow). */
  readonly keyRing: TxSigner[] = [];

  constructor(options: ArtaQuantumAdapterOptions = {}) {
    const metadata = options.metadata ?? {};
    const overrides = metadata as Record<string, unknown>;
    for (const field of ["chainId", "bech32Prefix", "baseDenom", "displayDenom", "decimals"]) {
      if (overrides[field] !== undefined) {
        throw new DevnetIdentityError(field, String(overrides[field]));
      }
    }
    const identity = (this.constructor as typeof ArtaQuantumDevnetAdapter).identity;
    this.metadata = {
      chainId: identity.chainId,
      bech32Prefix: identity.bech32Prefix,
      baseDenom: identity.baseDenom,
      displayDenom: identity.displayDenom,
      decimals: identity.decimals,
      rpcUrl: metadata.rpcUrl ?? "http://127.0.0.1:26657",
    };
    this.gasPriceMillibase = options.gasPriceMillibase ?? GAS_PRICE_MILLIBASE;
    this.registry.register("/cosmos.bank.v1beta1.MsgSend", MsgSend);
  }

  async connect(): Promise<void> {
    if (!this.client) {
      this.client = await StargateClient.connect(this.metadata.rpcUrl);
    }
  }

  private get requireClient(): StargateClient {
    if (!this.client) throw new Error("adapter not connected; call connect() first");
    return this.client;
  }

  private async simulateClient(signer: TxSigner): Promise<SigningStargateClient> {
    const cached = this.simClients.get(signer.address);
    if (cached) return cached;
    {
      const offline: OfflineDirectSigner = {
        getAccounts: async () => [
          {
            address: signer.address,
            algo: "secp256k1",
            pubkey: signer.pubkeyCompressed,
          },
        ],
        signDirect: async (signerAddress, signDoc) => {
          if (signerAddress !== signer.address) throw new Error("unknown signer");
          const signature = await signer.signDirect(signDoc);
          return {
            signed: signDoc,
            signature: {
              pub_key: {
                type: "tendermint/PubKeySecp256k1",
                value: toBase64(signer.pubkeyCompressed),
              },
              signature: toBase64(signature),
            },
          };
        },
      };
      const client = await SigningStargateClient.connectWithSigner(this.metadata.rpcUrl, offline);
      this.simClients.set(signer.address, client);
      return client;
    }
  }

  /** Latest committed block height — used for envelope timeouts. */
  async latestHeight(): Promise<bigint> {
    await this.connect();
    return BigInt(await this.requireClient.getHeight());
  }

  async nodeChainId(): Promise<string> {
    await this.connect();
    return this.requireClient.getChainId();
  }

  async assertChainId(): Promise<void> {
    const actual = await this.nodeChainId();
    if (actual !== this.metadata.chainId) {
      throw new WrongNetworkError(this.metadata.chainId, actual);
    }
  }

  validateAddress(address: string): void {
    validateBech32Address(address, this.metadata.bech32Prefix);
  }

  async getAccountState(address: string): Promise<AccountState> {
    this.validateAddress(address);
    await this.assertChainId();
    const client = this.requireClient;
    const account = await client.getAccount(address);
    const balance = await client.getBalance(address, this.metadata.baseDenom);
    if (!account) {
      return { address, accountNumber: 0n, sequence: 0n, balanceBase: balance.amount };
    }
    return {
      address,
      accountNumber: BigInt(account.accountNumber),
      sequence: BigInt(account.sequence),
      balanceBase: balance.amount,
    };
  }

  async buildTransfer(params: TransferParams): Promise<UnsignedTransfer> {
    this.validateAddress(params.fromAddress);
    this.validateAddress(params.toAddress);
    validateAmountBase(params.amountBase);
    await this.assertChainId();
    const state = await this.getAccountState(params.fromAddress);
    return { params, accountNumber: state.accountNumber, sequence: state.sequence };
  }

  buildTransferMessages(unsigned: UnsignedTransfer): EncodeObject[] {
    const { fromAddress, toAddress, amountBase } = unsigned.params;
    return [
      {
        typeUrl: "/cosmos.bank.v1beta1.MsgSend",
        value: MsgSend.fromPartial({
          fromAddress,
          toAddress,
          amount: [{ denom: this.metadata.baseDenom, amount: amountBase }],
        }),
      },
    ];
  }

  /** Simulate the transfer and quote gas + fee strictly in the base denom. */
  async estimateFee(unsigned: UnsignedTransfer, signer: TxSigner): Promise<FeeQuote> {
    await this.assertChainId();
    const simClient = await this.simulateClient(signer);
    const gasUsed = await simClient.simulate(
      signer.address,
      this.buildTransferMessages(unsigned),
      unsigned.params.memo ?? "",
    );
    return quoteFee(gasUsed, this.gasPriceMillibase);
  }

  async sign(unsigned: UnsignedTransfer, fee: FeeQuote, signer: TxSigner): Promise<Uint8Array> {
    if (signer.address !== unsigned.params.fromAddress) {
      throw new Error(
        `key address ${signer.address} does not match fromAddress ${unsigned.params.fromAddress}`,
      );
    }
    validateAmountBase(unsigned.params.amountBase);
    validateGasLimit(fee.gasLimit);
    assertFeeDenom(fee.feeDenom, this.metadata.baseDenom);
    await this.assertChainId();
    const signed = await signDirectTransfer({
      unsigned,
      fee,
      signer,
      chainId: this.metadata.chainId,
      messages: this.buildTransferMessages(unsigned),
      registry: this.registry,
      memo: unsigned.params.memo ?? "",
      baseDenom: this.metadata.baseDenom,
    });
    return signed.txBytes;
  }

  async broadcast(signedTx: Uint8Array): Promise<BroadcastResult> {
    await this.assertChainId();
    const client = this.requireClient;
    const txHash = await client.broadcastTxSync(signedTx);
    return { txHash, accepted: true };
  }

  async confirm(txHash: string, timeoutMs = 60_000): Promise<Confirmation> {
    await this.assertChainId();
    const client = this.requireClient;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const tx = await client.getTx(txHash);
      if (tx) {
        return { txHash, height: BigInt(tx.height), code: tx.code, success: tx.code === 0 };
      }
      if (Date.now() > deadline) throw new ConfirmationTimeoutError(txHash);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
  }

  /**
   * End-to-end transfer with the spec-required sequence-mismatch policy:
   * on deliver-time code 32 the fresh account state is re-queried and a new
   * signature is produced only after `confirmRetry` approves it.
   */
  async transferWithRetry(params: {
    readonly toAddress: string;
    readonly amountBase: string;
    readonly memo?: string;
    readonly signer: TxSigner;
    readonly confirmRetry: (fresh: AccountState) => Promise<boolean>;
  }): Promise<{ unsigned: UnsignedTransfer; fee: FeeQuote; txHash: string; confirmation: Confirmation }> {
    let unsigned = await this.buildTransfer({
      fromAddress: params.signer.address,
      toAddress: params.toAddress,
      amountBase: params.amountBase,
      memo: params.memo,
    });
    let fee = await this.estimateFee(unsigned, params.signer);
    let signed = await this.sign(unsigned, fee, params.signer);
    let result = await this.broadcast(signed);

    let confirmation = await this.confirm(result.txHash);
    let retried = false;
    while (confirmation.code === SDK_CODE_INVALID_SEQUENCE) {
      const fresh = await this.getAccountState(params.signer.address);
      if (retried) {
        throw new SequenceMismatchError(params.signer.address, fresh.sequence, fresh.sequence);
      }
      if (!(await params.confirmRetry(fresh))) {
        throw new SequenceMismatchError(params.signer.address, unsigned.sequence, fresh.sequence);
      }
      retried = true;
      unsigned = { ...unsigned, accountNumber: fresh.accountNumber, sequence: fresh.sequence };
      fee = await this.estimateFee(unsigned, params.signer);
      signed = await this.sign(unsigned, fee, params.signer);
      result = await this.broadcast(signed);
      confirmation = await this.confirm(result.txHash);
    }
    if (!confirmation.success) {
      throw new BroadcastError(
        `tx ${result.txHash} included with non-zero code ${confirmation.code}`,
        confirmation.code,
      );
    }
    return { unsigned, fee, txHash: result.txHash, confirmation };
  }

  /** Create a fresh in-memory synthetic account (never persisted). */
  createSyntheticAccount(): TxSigner {
    const signer = createEphemeralSigner(this.metadata.bech32Prefix);
    this.keyRing.push(signer);
    return signer;
  }
}
