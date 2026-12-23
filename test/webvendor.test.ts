import { describe, expect, it } from "vitest";

import { decodeBech32, encodeBech32 } from "../web/vendor/bech32.js";
import { pubkeyToAddressBytes, ripemd160, sha256 } from "../web/vendor/hashes.js";
import { _internals, getPublicKey, signDigest, verifyDigest } from "../web/vendor/secp256k1.js";
import { encodeAuthInfo, encodeMsgSend, encodeSignDoc, encodeTxBody } from "../web/vendor/cosmos-tx.js";

function hex(bytes: Uint8Array) {
  return Array.from(bytes, (b: number) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(h: string) {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

describe("hashes", () => {
  it("sha256 known vector", () => {
    expect(hex(sha256(new TextEncoder().encode("abc")))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("sha256 empty", () => {
    expect(hex(sha256(new Uint8Array(0)))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("ripemd160 known vector", () => {
    expect(hex(ripemd160(new TextEncoder().encode("abc")))).toBe("8eb208f7e05d987a9b044a8e98c6b087f15a0bfc");
  });

  it("ripemd160 empty", () => {
    expect(hex(ripemd160(new Uint8Array(0)))).toBe("9c1185a5c5e9fc54612808977ee8f548b2258d31");
  });
});

describe("bech32", () => {
  it("round-trips with checksum", () => {
    const data = new Uint8Array(20).fill(0x42);
    const addr = encodeBech32("arta", data);
    expect(addr.startsWith("arta1")).toBe(true);
    const decoded = decodeBech32(addr);
    expect(decoded.hrp).toBe("arta");
    expect(hex(decoded.bytes)).toBe(hex(data));
  });

  it("detects corrupted checksum", () => {
    const addr = encodeBech32("arta", new Uint8Array(20).fill(1));
    const bad = addr.slice(0, -1) + (addr.endsWith("q") ? "p" : "q");
    expect(() => decodeBech32(bad)).toThrow(/checksum/);
  });
});

describe("secp256k1", () => {
  it("generator times 1 = known G (compressed)", () => {
    const one = new Uint8Array(32);
    one[31] = 1;
    const pub = getPublicKey(one, true);
    expect(hex(pub)).toBe("0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
  });

  it("sign/verify round-trip, deterministic", () => {
    const priv = fromHex("11".repeat(32));
    const digest = sha256(new TextEncoder().encode("arta quantum"));
    const sig = signDigest(priv, digest);
    const pub = getPublicKey(priv, true);
    expect(verifyDigest(pub, digest, sig)).toBe(true);
    // RFC6979: same inputs -> same signature
    expect(hex(signDigest(priv, digest))).toBe(hex(sig));
  });

  it("rejects tampered digest", () => {
    const priv = fromHex("22".repeat(32));
    const digest = sha256(new TextEncoder().encode("arta"));
    const sig = signDigest(priv, digest);
    const other = sha256(new TextEncoder().encode("arta!"));
    expect(verifyDigest(getPublicKey(priv, true), other, sig)).toBe(false);
  });
});

describe("cosmos-tx encoding matches the Go fixture", () => {
  // Same inputs as arta-quantum app TestSignDocFixture (after coin rename),
  // with a fixed sender key so the bytes are reproducible. The sender
  // address was cross-checked against a Go run of the same private key:
  // privkey 0x11*32 -> arta1l3e9pgs3mmwuwrh95fecme0s0qtn28806qq4rn.
  it("SignDoc bytes reproduce the Go reference encoding", async () => {
    const priv = fromHex("11".repeat(32));
    const pub = getPublicKey(priv, true);
    const fromAddr = encodeBech32("arta", pubkeyToAddressBytes(pub));
    expect(fromAddr).toBe("arta1l3e9pgs3mmwuwrh95fecme0s0qtn28806qq4rn");
    const toAddr = encodeBech32("arta", new Uint8Array(20).fill(0x42));

    const msgSend = encodeMsgSend({
      fromAddress: fromAddr,
      toAddress: toAddr,
      denom: "art",
      amount: "1000000",
    });
    const bodyBytes = encodeTxBody(
      [{ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: msgSend }],
      "arta wallet sign fixture",
    );
    const authInfoBytes = encodeAuthInfo({
      pubkeyCompressed: pub,
      sequence: 0,
      feeDenom: "art",
      feeAmount: "5000",
      gasLimit: 87548,
    });
    const signDoc = encodeSignDoc({
      bodyBytes,
      authInfoBytes,
      chainId: "arta-quantum-devnet-1",
      accountNumber: 7,
    });

    const b64 = (u8: Uint8Array) => Buffer.from(u8).toString("base64");
    expect(b64(bodyBytes)).toBe(
      "CooBChwvY29zbW9zLmJhbmsudjFiZXRhMS5Nc2dTZW5kEmoKK2FydGExbDNlOXBnczNtbXd1d3JoOTVmZWNtZTBzMHF0bjI4ODA2cXE0cm4SK2FydGExZ2ZweXlzanpnZnB5eXNqemdmcHl5c2p6Z2ZweXlzanozbWV2d24aDgoDYXJ0EgcxMDAwMDAwEhhhcnRhIHdhbGxldCBzaWduIGZpeHR1cmU=",
    );
    expect(b64(authInfoBytes)).toBe(
      "Ck4KRgofL2Nvc21vcy5jcnlwdG8uc2VjcDI1NmsxLlB1YktleRIjCiEDTzVb3LfMCvco7zzOuWFdkGhLtbLKX4WasPC3BAdYcaoSBAoCCAESEQoLCgNhcnQSBDUwMDAQ/KsF",
    );
    expect(b64(signDoc)).toBe(
      "CqcBCooBChwvY29zbW9zLmJhbmsudjFiZXRhMS5Nc2dTZW5kEmoKK2FydGExbDNlOXBnczNtbXd1d3JoOTVmZWNtZTBzMHF0bjI4ODA2cXE0cm4SK2FydGExZ2ZweXlzanpnZnB5eXNqemdmcHl5c2p6Z2ZweXlzanozbWV2d24aDgoDYXJ0EgcxMDAwMDAwEhhhcnRhIHdhbGxldCBzaWduIGZpeHR1cmUSYwpOCkYKHy9jb3Ntb3MuY3J5cHRvLnNlY3AyNTZrMS5QdWJLZXkSIwohA081W9y3zAr3KO88zrlhXZBoS7Wyyl+FmrDwtwQHWHGqEgQKAggBEhEKCwoDYXJ0EgQ1MDAwEPyrBRoVYXJ0YS1xdWFudHVtLWRldm5ldC0xIAc=",
    );
  });
});
