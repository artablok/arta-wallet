/**
 * Pure validation helpers shared by adapters and unit tests.
 * No network access here — everything is deterministic.
 */

import { AddressFormatError, FeeDenomError } from "./adapter.js";
import { fromBech32 } from "./bech32.js";

export const MAX_BASE_AMOUNT = 2n ** 64n - 1n;
export const MIN_GAS_LIMIT = 1n;
export const MAX_GAS_LIMIT = 100_000_000n;

/** Validate a strictly-positive integer base-denom amount. */
export function validateAmountBase(amountBase: string, max: bigint = MAX_BASE_AMOUNT): bigint {
  if (!/^[0-9]+$/.test(amountBase)) {
    throw new AddressFormatError(`amount must be an unsigned integer string, got "${amountBase}"`);
  }
  const value = BigInt(amountBase);
  if (value <= 0n) {
    throw new AddressFormatError(`amount must be > 0 base units, got ${amountBase}`);
  }
  if (value > max) {
    throw new AddressFormatError(`amount ${amountBase} exceeds maximum ${max.toString()}`);
  }
  return value;
}

/** Validate gas limit bounds. */
export function validateGasLimit(gasLimit: bigint): bigint {
  if (gasLimit < MIN_GAS_LIMIT || gasLimit > MAX_GAS_LIMIT) {
    throw new AddressFormatError(
      `gas limit ${gasLimit.toString()} outside [${MIN_GAS_LIMIT}, ${MAX_GAS_LIMIT}]`,
    );
  }
  return gasLimit;
}

/**
 * Ensures a fee is quoted strictly in the chain base denom.
 * The wallet must refuse to sign anything else (possible misconfigured or
 * malicious endpoint).
 */
export function assertFeeDenom(denom: string, expectedBaseDenom: string): void {
  if (denom !== expectedBaseDenom) {
    throw new FeeDenomError(expectedBaseDenom);
  }
}

/** Validate a Bech32 account address: expected prefix and 20-byte payload. */
export function validateBech32Address(address: string, expectedPrefix: string): void {
  const decoded = fromBech32(address);
  if (decoded.prefix !== expectedPrefix) {
    throw new AddressFormatError(
      `address prefix mismatch: expected "${expectedPrefix}", got "${decoded.prefix}" in "${address}"`,
    );
  }
  if (decoded.data.length !== 20) {
    throw new AddressFormatError(`address payload must be 20 bytes, got ${decoded.data.length}`);
  }
}

export function isSequenceMismatchMessage(message: string): boolean {
  const m = message.toLowerCase();
  return m.includes("sequence") && (m.includes("mismatch") || m.includes("invalid account sequence"));
}
