/**
 * Offline transaction envelopes.
 *
 * Splitting the transaction lifecycle into independent phases:
 *   quote  -> produce an unsigned, strictly validated JSON envelope
 *   sign   -> produce a signed envelope (hash-linked to the request)
 *   broadcast / confirm -> on-chain submission and inclusion check
 *
 * Envelopes are versioned, tamper-evident (requestSha256), time-bounded
 * (timeoutHeight) and never contain secrets.
 */

import { createHash, randomBytes } from "node:crypto";
import { existsSync, renameSync, writeFileSync } from "node:fs";

import { DEVNET_BASE_DENOM, DEVNET_BECH32_PREFIX, DEVNET_CHAIN_ID } from "./arta-quantum-devnet.js";
import { AddressFormatError, FeeDenomError, type UnsignedTransfer } from "./adapter.js";
import { MAX_GAS_LIMIT, MIN_GAS_LIMIT, validateAmountBase, validateBech32Address } from "./validate.js";

export const ENVELOPE_SCHEMA_VERSION = 1;
/** Envelopes stay signable for this many blocks after quoting. */
export const ENVELOPE_TTL_BLOCKS = 100n;

const UINT = /^(0|[1-9][0-9]*)$/;
const HEX = /^[0-9a-f]{16,128}$/;

export class EnvelopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvelopeError";
  }
}

export class ExpiredRequestError extends Error {
  constructor(
    readonly timeoutHeight: bigint,
    readonly currentHeight: bigint,
  ) {
    super(`request expired: timeoutHeight ${timeoutHeight} < current height ${currentHeight}`);
    this.name = "ExpiredRequestError";
  }
}

export class SequenceReuseError extends Error {
  constructor(
    readonly account: string,
    readonly sequence: bigint,
  ) {
    super(`account+sequence already used in this process: ${account} @ ${sequence}`);
    this.name = "SequenceReuseError";
  }
}

/** Stable JSON stringify with sorted keys — used for hashing. */
export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(record[k])}`).join(",")}}`;
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export interface UnsignedEnvelope {
  readonly schemaVersion: typeof ENVELOPE_SCHEMA_VERSION;
  readonly requestId: string;
  readonly chainId: string;
  readonly rpcUrl: string;
  readonly fromAddress: string;
  readonly toAddress: string;
  readonly amountBase: string;
  readonly denom: string;
  readonly memo: string;
  readonly accountNumber: string;
  readonly sequence: string;
  readonly gasLimit: string;
  readonly feeBase: string;
  readonly gasPriceBase: string;
  readonly timeoutHeight: string;
  readonly createdAt: string;
}

export interface SignedEnvelope {
  readonly schemaVersion: typeof ENVELOPE_SCHEMA_VERSION;
  readonly request: UnsignedEnvelope;
  readonly requestSha256: string;
  readonly txBytesBase64: string;
  readonly createdAt: string;
}

const UNSIGNED_KEYS = [
  "schemaVersion",
  "requestId",
  "chainId",
  "rpcUrl",
  "fromAddress",
  "toAddress",
  "amountBase",
  "denom",
  "memo",
  "accountNumber",
  "sequence",
  "gasLimit",
  "feeBase",
  "gasPriceBase",
  "timeoutHeight",
  "createdAt",
] as const;

function assertKeys(obj: Record<string, unknown>, allowed: readonly string[], kind: string): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw new EnvelopeError(`${kind}: unknown field "${key}"`);
  }
  for (const key of allowed) {
    if (!(key in obj)) throw new EnvelopeError(`${kind}: missing field "${key}"`);
  }
}

function assertString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new EnvelopeError(`field "${field}" must be a non-empty string`);
  }
  return value;
}

function assertUint(value: unknown, field: string): string {
  const s = assertString(value, field);
  if (!UINT.test(s)) throw new EnvelopeError(`field "${field}" must be an unsigned integer string`);
  return s;
}

/** Strict validation of an unsigned envelope. Rejects unknown fields. */
export function validateUnsignedEnvelope(input: unknown): UnsignedEnvelope {
  if (typeof input !== "object" || input === null) throw new EnvelopeError("envelope must be an object");
  const obj = input as Record<string, unknown>;
  assertKeys(obj, UNSIGNED_KEYS, "unsigned envelope");

  if (obj.schemaVersion !== ENVELOPE_SCHEMA_VERSION) {
    throw new EnvelopeError(`unsupported schemaVersion ${String(obj.schemaVersion)}`);
  }
  const requestId = assertString(obj.requestId, "requestId");
  if (!HEX.test(requestId)) throw new EnvelopeError("requestId must be hex");

  const chainId = assertString(obj.chainId, "chainId");
  if (chainId !== DEVNET_CHAIN_ID) throw new EnvelopeError(`unexpected chainId "${chainId}"`);
  const rpcUrl = assertString(obj.rpcUrl, "rpcUrl");
  if (!/^https?:\/\//.test(rpcUrl)) throw new EnvelopeError("rpcUrl must be http(s)");

  const fromAddress = assertString(obj.fromAddress, "fromAddress");
  const toAddress = assertString(obj.toAddress, "toAddress");
  for (const [field, addr] of [
    ["fromAddress", fromAddress],
    ["toAddress", toAddress],
  ] as const) {
    try {
      validateBech32Address(addr, DEVNET_BECH32_PREFIX);
    } catch (error) {
      throw new EnvelopeError(`${field}: ${(error as Error).message}`);
    }
  }

  const amountBase = assertUint(obj.amountBase, "amountBase");
  try {
    validateAmountBase(amountBase);
  } catch (error) {
    throw new EnvelopeError(`amountBase: ${(error as Error).message}`);
  }
  const denom = assertString(obj.denom, "denom");
  if (denom !== DEVNET_BASE_DENOM) throw new FeeDenomError(DEVNET_BASE_DENOM);

  const memo = typeof obj.memo === "string" ? obj.memo : "";
  if (memo.length > 256) throw new EnvelopeError("memo too long");

  const accountNumber = assertUint(obj.accountNumber, "accountNumber");
  const sequence = assertUint(obj.sequence, "sequence");
  const gasLimit = assertUint(obj.gasLimit, "gasLimit");
  const gasLimitBig = BigInt(gasLimit);
  if (gasLimitBig < MIN_GAS_LIMIT || gasLimitBig > MAX_GAS_LIMIT) {
    throw new EnvelopeError(`gasLimit outside [${MIN_GAS_LIMIT}, ${MAX_GAS_LIMIT}]`);
  }
  const feeBase = assertUint(obj.feeBase, "feeBase");
  if (BigInt(feeBase) === 0n) throw new EnvelopeError("feeBase must be > 0");
  const gasPriceBase = assertString(obj.gasPriceBase, "gasPriceBase");
  if (!/^[0-9]+(\.[0-9]+)?$/.test(gasPriceBase)) throw new EnvelopeError("invalid gasPriceBase");

  const timeoutHeight = assertUint(obj.timeoutHeight, "timeoutHeight");
  const createdAt = assertString(obj.createdAt, "createdAt");
  if (Number.isNaN(Date.parse(createdAt))) throw new EnvelopeError("createdAt must be ISO-8601");

  return {
    schemaVersion: ENVELOPE_SCHEMA_VERSION,
    requestId,
    chainId,
    rpcUrl,
    fromAddress,
    toAddress,
    amountBase,
    denom,
    memo,
    accountNumber,
    sequence,
    gasLimit,
    feeBase,
    gasPriceBase,
    timeoutHeight,
    createdAt,
  };
}

const SIGNED_KEYS = ["schemaVersion", "request", "requestSha256", "txBytesBase64", "createdAt"] as const;

/** Strict validation of a signed envelope, including the request hash. */
export function validateSignedEnvelope(input: unknown): SignedEnvelope {
  if (typeof input !== "object" || input === null)
    throw new EnvelopeError("signed envelope must be an object");
  const obj = input as Record<string, unknown>;
  assertKeys(obj, SIGNED_KEYS, "signed envelope");
  if (obj.schemaVersion !== ENVELOPE_SCHEMA_VERSION) {
    throw new EnvelopeError(`unsupported schemaVersion ${String(obj.schemaVersion)}`);
  }
  const request = validateUnsignedEnvelope(obj.request);
  const requestSha256 = assertString(obj.requestSha256, "requestSha256");
  if (!/^[0-9a-f]{64}$/.test(requestSha256)) throw new EnvelopeError("requestSha256 must be 64 hex chars");
  const recomputed = sha256Hex(canonicalStringify(request));
  if (recomputed !== requestSha256) {
    throw new EnvelopeError(
      `request hash mismatch: envelope declares ${requestSha256}, recomputed ${recomputed}`,
    );
  }
  const txBytesBase64 = assertString(obj.txBytesBase64, "txBytesBase64");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(txBytesBase64)) throw new EnvelopeError("txBytesBase64 must be base64");
  const createdAt = assertString(obj.createdAt, "createdAt");
  if (Number.isNaN(Date.parse(createdAt))) throw new EnvelopeError("createdAt must be ISO-8601");
  return { schemaVersion: ENVELOPE_SCHEMA_VERSION, request, requestSha256, txBytesBase64, createdAt };
}

export function newRequestId(): string {
  return randomBytes(16).toString("hex");
}

/** Envelope fields must not smuggle in addresses from other prefixes. */
export function assertEnvelopeMatchesTransfer(envelope: UnsignedEnvelope, transfer: UnsignedTransfer): void {
  if (envelope.fromAddress !== transfer.params.fromAddress)
    throw new AddressFormatError("fromAddress drifted");
  if (envelope.toAddress !== transfer.params.toAddress) throw new AddressFormatError("toAddress drifted");
  if (envelope.amountBase !== transfer.params.amountBase) throw new AddressFormatError("amountBase drifted");
  if (envelope.sequence !== transfer.sequence.toString()) throw new EnvelopeError("sequence drifted");
  if (envelope.accountNumber !== transfer.accountNumber.toString()) {
    throw new EnvelopeError("accountNumber drifted");
  }
}

/** Enforce the timeout window. Call before signing and broadcasting. */
export function assertNotExpired(timeoutHeight: bigint, currentHeight: bigint): void {
  if (currentHeight > timeoutHeight) throw new ExpiredRequestError(timeoutHeight, currentHeight);
}

/**
 * In-process nonce ledger: signing the same account+sequence twice requires
 * explicit confirmation. Automatic retries stay impossible.
 */
export class NonceTracker {
  private readonly used = new Set<string>();

  static key(account: string, sequence: bigint): string {
    return `${account}@${sequence.toString()}`;
  }

  /** Throws SequenceReuseError unless reuseConfirmed is set. */
  mark(account: string, sequence: bigint, reuseConfirmed = false): void {
    const key = NonceTracker.key(account, sequence);
    if (this.used.has(key) && !reuseConfirmed) {
      throw new SequenceReuseError(account, sequence);
    }
    this.used.add(key);
  }

  has(account: string, sequence: bigint): boolean {
    return this.used.has(NonceTracker.key(account, sequence));
  }

  reset(): void {
    this.used.clear();
  }
}

/** Shared ledger for CLI processes (one command = one process). */
export const defaultNonceTracker = new NonceTracker();

/**
 * Atomically write an envelope file with mode 0600. Refuses to overwrite
 * an existing file so a quote cannot silently clobber a signed artifact.
 */
export function writeEnvelopeAtomic(path: string, value: unknown): void {
  if (existsSync(path)) {
    throw new EnvelopeError(`refusing to overwrite existing file: ${path}`);
  }
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
}
