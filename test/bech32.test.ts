import { toBech32 } from "@cosmjs/encoding";
import { describe, expect, it } from "vitest";

import { AddressFormatError } from "../src/adapter.js";
import { fromBech32 } from "../src/bech32.js";
import { validateBech32Address } from "../src/validate.js";

const PREFIX = "arta";

function artaAddress(data: Uint8Array): string {
  return toBech32(PREFIX, data);
}

describe("bech32 address validation", () => {
  it("accepts a well-formed arta address", () => {
    const addr = artaAddress(new Uint8Array(20).fill(0x42));
    expect(() => validateBech32Address(addr, PREFIX)).not.toThrow();
    expect(fromBech32(addr).data.length).toBe(20);
  });

  it("rejects a cosmos-prefixed address", () => {
    const addr = toBech32("cosmos", new Uint8Array(20).fill(1));
    expect(() => validateBech32Address(addr, PREFIX)).toThrow(AddressFormatError);
    expect(() => validateBech32Address(addr, PREFIX)).toThrow(/prefix mismatch/);
  });

  it("rejects a corrupted checksum", () => {
    const addr = artaAddress(new Uint8Array(20).fill(0x42));
    const corrupted = addr.slice(0, -1) + (addr.endsWith("q") ? "p" : "q");
    expect(() => validateBech32Address(corrupted, PREFIX)).toThrow(AddressFormatError);
  });

  it("rejects wrong payload length", () => {
    const short = artaAddress(new Uint8Array(19));
    expect(() => validateBech32Address(short, PREFIX)).toThrow(/20 bytes/);
    const long = artaAddress(new Uint8Array(21));
    expect(() => validateBech32Address(long, PREFIX)).toThrow(/20 bytes/);
  });

  it("rejects mixed case and garbage", () => {
    const addr = artaAddress(new Uint8Array(20).fill(0x42));
    const mixed = addr.slice(0, 4).toUpperCase() + addr.slice(4);
    expect(() => validateBech32Address(mixed, PREFIX)).toThrow(AddressFormatError);
    expect(() => validateBech32Address("not-an-address", PREFIX)).toThrow(AddressFormatError);
  });
});
