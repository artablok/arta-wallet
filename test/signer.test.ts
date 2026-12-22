import { fromBech32 } from "../src/bech32.js";
import { describe, expect, it } from "vitest";
import { SignDoc } from "cosmjs-types/cosmos/tx/v1beta1/tx";

import { createEphemeralSigner, createMnemonicSigner, createRawKeySigner } from "../src/signer.js";
import { validateBech32Address } from "../src/validate.js";

const PREFIX = "arta";
// BIP39 test vector mnemonic (public test data, no real value anywhere).
const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("raw key signers", () => {
  it("derives an arta address and signs a SignDoc", async () => {
    const privkey = new Uint8Array(32).fill(0x11);
    const signer = createRawKeySigner(privkey, PREFIX);
    validateBech32Address(signer.address, PREFIX);
    expect(fromBech32(signer.address).data.length).toBe(20);
    expect(signer.pubkeyAny.typeUrl).toBe("/cosmos.crypto.secp256k1.PubKey");

    const signDoc = SignDoc.fromPartial({
      bodyBytes: new Uint8Array([1, 2, 3]),
      authInfoBytes: new Uint8Array([4, 5, 6]),
      chainId: "arta-quantum-devnet-1",
      accountNumber: 7n,
    });
    const signature = await signer.signDirect(signDoc);
    expect(signature.length).toBe(64);
  });

  it("is deterministic for the same key and SignDoc", async () => {
    const privkey = new Uint8Array(32).fill(0x22);
    const a = createRawKeySigner(privkey, PREFIX);
    const b = createRawKeySigner(privkey, PREFIX);
    expect(a.address).toBe(b.address);
    const signDoc = SignDoc.fromPartial({ chainId: "arta-quantum-devnet-1", accountNumber: 1n });
    expect(await a.signDirect(signDoc)).toEqual(await b.signDirect(signDoc));
  });

  it("creates distinct ephemeral signers", () => {
    const a = createEphemeralSigner(PREFIX);
    const b = createEphemeralSigner(PREFIX);
    expect(a.address).not.toBe(b.address);
  });

  it("rejects non-32-byte keys", () => {
    expect(() => createRawKeySigner(new Uint8Array(16), PREFIX)).toThrow(/32 bytes/);
  });
});

describe("mnemonic signers", () => {
  it("derives a valid arta address", async () => {
    const signer = await createMnemonicSigner(TEST_MNEMONIC, PREFIX);
    validateBech32Address(signer.address, PREFIX);
    expect(signer.pubkeyAny.typeUrl).toBe("/cosmos.crypto.secp256k1.PubKey");
  });

  it("signs via the HD wallet path", async () => {
    const signer = await createMnemonicSigner(TEST_MNEMONIC, PREFIX);
    const signDoc = SignDoc.fromPartial({
      chainId: "arta-quantum-devnet-1",
      accountNumber: 3n,
      bodyBytes: new Uint8Array([9]),
      authInfoBytes: new Uint8Array([8]),
    });
    const signature = await signer.signDirect(signDoc);
    expect(signature.length).toBe(64);
  });
});
