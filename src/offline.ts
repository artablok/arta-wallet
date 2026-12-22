/**
 * Offline transaction phases built on envelopes:
 *   quote → sign → broadcast → confirm.
 *
 * Each phase is independently callable and independently testable. quote
 * never signs; sign never broadcasts; broadcast never confirms; confirm
 * never retries automatically.
 */

import { toBase64 } from "@cosmjs/encoding";

import { BroadcastError, type FeeQuote, type UnsignedTransfer } from "./adapter.js";
import { ArtaQuantumDevnetAdapter } from "./arta-quantum-devnet.js";
import type { TxSigner } from "./signer.js";
import {
  ENVELOPE_TTL_BLOCKS,
  NonceTracker,
  assertEnvelopeMatchesTransfer,
  assertNotExpired,
  canonicalStringify,
  newRequestId,
  sha256Hex,
  validateSignedEnvelope,
  validateUnsignedEnvelope,
  type SignedEnvelope,
  type UnsignedEnvelope,
} from "./envelope.js";

/** quote: build + simulate the transfer and freeze it into an envelope. */
export async function quoteTransferEnvelope(
  adapter: ArtaQuantumDevnetAdapter,
  signer: TxSigner,
  params: { readonly toAddress: string; readonly amountBase: string; readonly memo?: string },
): Promise<UnsignedEnvelope> {
  const unsigned = await adapter.buildTransfer({
    fromAddress: signer.address,
    toAddress: params.toAddress,
    amountBase: params.amountBase,
    memo: params.memo,
  });
  const fee = await adapter.estimateFee(unsigned, signer);
  const height = await adapter.latestHeight();
  return envelopeFromUnsigned(adapter, unsigned, fee, height);
}

export function envelopeFromUnsigned(
  adapter: ArtaQuantumDevnetAdapter,
  unsigned: UnsignedTransfer,
  fee: FeeQuote,
  currentHeight: bigint,
  now: Date = new Date(),
): UnsignedEnvelope {
  return validateUnsignedEnvelope({
    schemaVersion: 1,
    requestId: newRequestId(),
    chainId: adapter.metadata.chainId,
    rpcUrl: adapter.metadata.rpcUrl,
    fromAddress: unsigned.params.fromAddress,
    toAddress: unsigned.params.toAddress,
    amountBase: unsigned.params.amountBase,
    denom: adapter.metadata.baseDenom,
    memo: unsigned.params.memo ?? "",
    accountNumber: unsigned.accountNumber.toString(),
    sequence: unsigned.sequence.toString(),
    gasLimit: fee.gasLimit.toString(),
    feeBase: fee.feeBase,
    gasPriceBase: fee.gasPriceBase,
    timeoutHeight: (currentHeight + ENVELOPE_TTL_BLOCKS).toString(),
    createdAt: now.toISOString(),
  });
}

/** sign: validate the envelope, enforce expiry + nonce policy, sign DIRECT. */
export async function signEnvelope(
  adapter: ArtaQuantumDevnetAdapter,
  signer: TxSigner,
  rawEnvelope: unknown,
  options: { readonly allowSequenceReuse?: boolean; readonly nonceTracker?: NonceTracker } = {},
): Promise<SignedEnvelope> {
  const envelope = validateUnsignedEnvelope(rawEnvelope);
  const height = await adapter.latestHeight();
  assertNotExpired(BigInt(envelope.timeoutHeight), height);
  assertEnvelopeMatchesTransfer(envelope, unsignedTransferFromEnvelope(envelope));

  const tracker = options.nonceTracker ?? new NonceTracker();
  tracker.mark(signer.address, BigInt(envelope.sequence), options.allowSequenceReuse ?? false);

  const unsigned = unsignedTransferFromEnvelope(envelope);
  const fee: FeeQuote = {
    gasLimit: BigInt(envelope.gasLimit),
    feeBase: envelope.feeBase,
    gasPriceBase: envelope.gasPriceBase,
    feeDenom: envelope.denom,
  };
  const txBytes = await adapter.sign(unsigned, fee, signer);
  const signed: SignedEnvelope = {
    schemaVersion: 1,
    request: envelope,
    requestSha256: sha256Hex(canonicalStringify(envelope)),
    txBytesBase64: toBase64(txBytes),
    createdAt: new Date().toISOString(),
  };
  return validateSignedEnvelope(signed);
}

/** broadcast: re-validate, re-check node chain ID + expiry, submit TxRaw. */
export async function broadcastEnvelope(
  adapter: ArtaQuantumDevnetAdapter,
  rawSigned: unknown,
): Promise<{ txHash: string }> {
  const signed = validateSignedEnvelope(rawSigned);
  await adapter.assertChainId();
  const height = await adapter.latestHeight();
  assertNotExpired(BigInt(signed.request.timeoutHeight), height);
  const { txBytes } = envelopeTxBytes(signed);
  const result = await adapter.broadcast(txBytes);
  return { txHash: result.txHash };
}

/** confirm: wait for inclusion and require code == 0. No automatic retry. */
export async function confirmEnvelope(
  adapter: ArtaQuantumDevnetAdapter,
  txHash: string,
): Promise<{ height: bigint; code: number }> {
  const confirmation = await adapter.confirm(txHash);
  if (!confirmation.success) {
    throw new BroadcastError(
      `tx ${txHash} included with non-zero code ${confirmation.code}`,
      confirmation.code,
    );
  }
  return { height: confirmation.height, code: confirmation.code };
}

export function envelopeTxBytes(signed: SignedEnvelope): { txBytes: Uint8Array } {
  const binary = Buffer.from(signed.txBytesBase64, "base64");
  return { txBytes: new Uint8Array(binary) };
}

function unsignedTransferFromEnvelope(envelope: UnsignedEnvelope): UnsignedTransfer {
  return {
    params: {
      fromAddress: envelope.fromAddress,
      toAddress: envelope.toAddress,
      amountBase: envelope.amountBase,
      memo: envelope.memo,
    },
    accountNumber: BigInt(envelope.accountNumber),
    sequence: BigInt(envelope.sequence),
  };
}
