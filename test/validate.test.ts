import { describe, expect, it } from "vitest";

import { AddressFormatError, FeeDenomError } from "../src/adapter.js";
import {
  MAX_BASE_AMOUNT,
  MAX_GAS_LIMIT,
  MIN_GAS_LIMIT,
  assertFeeDenom,
  isSequenceMismatchMessage,
  validateAmountBase,
  validateGasLimit,
} from "../src/validate.js";

describe("amount boundaries", () => {
  it("accepts positive integers", () => {
    expect(validateAmountBase("1")).toBe(1n);
    expect(validateAmountBase("1000000")).toBe(1000000n);
    expect(validateAmountBase(MAX_BASE_AMOUNT.toString())).toBe(MAX_BASE_AMOUNT);
  });

  it("rejects zero, negative and non-numeric", () => {
    expect(() => validateAmountBase("0")).toThrow(/must be > 0/);
    expect(() => validateAmountBase("-5")).toThrow(AddressFormatError);
    expect(() => validateAmountBase("1.5")).toThrow(AddressFormatError);
    expect(() => validateAmountBase("abc")).toThrow(AddressFormatError);
    expect(() => validateAmountBase("")).toThrow(AddressFormatError);
  });

  it("rejects amounts above the cap", () => {
    expect(() => validateAmountBase((MAX_BASE_AMOUNT + 1n).toString())).toThrow(/exceeds maximum/);
  });
});

describe("gas limit boundaries", () => {
  it("accepts values inside the window", () => {
    expect(validateGasLimit(MIN_GAS_LIMIT)).toBe(MIN_GAS_LIMIT);
    expect(validateGasLimit(87_548n)).toBe(87_548n);
    expect(validateGasLimit(MAX_GAS_LIMIT)).toBe(MAX_GAS_LIMIT);
  });

  it("rejects values outside the window", () => {
    expect(() => validateGasLimit(0n)).toThrow(/outside/);
    expect(() => validateGasLimit(MAX_GAS_LIMIT + 1n)).toThrow(/outside/);
  });
});

describe("fee denom strictness", () => {
  it("accepts the strict base denom", () => {
    expect(() => assertFeeDenom("uarta", "uarta")).not.toThrow();
  });

  it("rejects any other denom", () => {
    expect(() => assertFeeDenom("stake", "uarta")).toThrow(FeeDenomError);
    expect(() => assertFeeDenom("testtoken", "uarta")).toThrow(FeeDenomError);
  });
});

describe("sequence mismatch detection", () => {
  it("recognizes SDK error phrasing", () => {
    expect(isSequenceMismatchMessage("account sequence mismatch, expected 10, got 9")).toBe(true);
    expect(isSequenceMismatchMessage("invalid account sequence")).toBe(true);
    expect(isSequenceMismatchMessage("insufficient funds")).toBe(false);
    expect(isSequenceMismatchMessage("")).toBe(false);
  });
});
