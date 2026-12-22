import { toBech32 } from "@cosmjs/encoding";
import { unlinkSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import type { FeeQuote, UnsignedTransfer } from "../src/adapter.js";
import { ArtaQuantumDevnetAdapter } from "../src/arta-quantum-devnet.js";
import {
  ENVELOPE_TTL_BLOCKS,
  EnvelopeError,
  ExpiredRequestError,
  NonceTracker,
  SequenceReuseError,
  assertNotExpired,
  canonicalStringify,
  sha256Hex,
  validateSignedEnvelope,
  validateUnsignedEnvelope,
  writeEnvelopeAtomic,
  type SignedEnvelope,
  type UnsignedEnvelope,
} from "../src/envelope.js";
import {
  broadcastEnvelope,
  envelopeFromUnsigned,
  quoteTransferEnvelope,
  signEnvelope,
} from "../src/offline.js";
import { createRawKeySigner, type TxSigner } from "../src/signer.js";

class MockedAdapter extends ArtaQuantumDevnetAdapter {
  height = 100n;
  state = { address: "", accountNumber: 7n, sequence: 3n, balanceBase: "1000000" };
  broadcastLog: Uint8Array[] = [];
  signDirectCalls = 0;
  realSign = true;

  override async nodeChainId(): Promise<string> {
    return "arta-quantum-devnet-1";
  }

  override async latestHeight(): Promise<bigint> {
    return this.height;
  }

  override async getAccountState(address: string) {
    this.validateAddress(address);
    return { ...this.state, address };
  }

  override async estimateFee(): Promise<FeeQuote> {
    return { gasLimit: 87_548n, feeBase: "5000", gasPriceBase: "0.057", feeDenom: "uarta" };
  }

  override async sign(_u: UnsignedTransfer, _f: FeeQuote, signer: TxSigner): Promise<Uint8Array> {
    this.signDirectCalls += 1;
    if (!this.realSign) throw new Error("sign must not be called");
    const s = signer as TxSigner & { signDirect: TxSigner["signDirect"] };
    void s;
    return new Uint8Array([1, 2, 3, 4]);
  }

  override async broadcast(txBytes: Uint8Array): Promise<{ txHash: string; accepted: boolean }> {
    this.broadcastLog.push(txBytes);
    return { txHash: "MOCKHASH", accepted: true };
  }
}

const SIGNER = () => createRawKeySigner(new Uint8Array(32).fill(0x11), "arta");
const OTHER = () => createRawKeySigner(new Uint8Array(32).fill(0x22), "arta").address;

function makeEnvelope(overrides: Partial<Record<string, unknown>> = {}): UnsignedEnvelope {
  const adapter = new MockedAdapter();
  const unsigned: UnsignedTransfer = {
    params: { fromAddress: SIGNER().address, toAddress: OTHER(), amountBase: "1000", memo: "" },
    accountNumber: 7n,
    sequence: 3n,
  };
  const fee: FeeQuote = { gasLimit: 87_548n, feeBase: "5000", gasPriceBase: "0.057", feeDenom: "uarta" };
  const env = envelopeFromUnsigned(adapter, unsigned, fee, 100n, new Date("2026-12-22T00:00:00Z"));
  return validateUnsignedEnvelope({ ...env, ...overrides });
}

describe("unsigned envelope schema", () => {
  it("accepts a well-formed envelope", () => {
    const env = makeEnvelope();
    expect(env.timeoutHeight).toBe((100n + ENVELOPE_TTL_BLOCKS).toString());
    expect(env.chainId).toBe("arta-quantum-devnet-1");
    expect(env.denom).toBe("uarta");
  });

  it("rejects unknown fields", () => {
    const env = makeEnvelope() as unknown as Record<string, unknown>;
    expect(() => validateUnsignedEnvelope({ ...env, extra: 1 })).toThrow(/unknown field/);
  });

  it("rejects wrong chain, denom, addresses, amount and fee", () => {
    const env = makeEnvelope() as unknown as Record<string, unknown>;
    const foreign = toBech32("cosmos", new Uint8Array(20).fill(9));
    expect(() => validateUnsignedEnvelope({ ...env, chainId: "cosmoshub-4" })).toThrow(/chainId/);
    expect(() => validateUnsignedEnvelope({ ...env, denom: "stake" })).toThrow(/fee denom/i);
    expect(() => validateUnsignedEnvelope({ ...env, fromAddress: foreign })).toThrow(/fromAddress/);
    expect(() => validateUnsignedEnvelope({ ...env, amountBase: "0" })).toThrow(/amountBase/);
    expect(() => validateUnsignedEnvelope({ ...env, feeBase: "0" })).toThrow(/feeBase/);
    expect(() => validateUnsignedEnvelope({ ...env, sequence: "-1" })).toThrow(/sequence/);
  });

  it("expired requests are rejected before signing and broadcasting", () => {
    expect(() => assertNotExpired(50n, 100n)).toThrow(ExpiredRequestError);
    expect(() => assertNotExpired(100n, 100n)).not.toThrow();
  });
});

describe("signed envelope", () => {
  it("contains hash, txBytes and no secrets", async () => {
    const adapter = new MockedAdapter();
    const signer = SIGNER();
    adapter.state = { address: signer.address, accountNumber: 7n, sequence: 3n, balanceBase: "1" };
    const envelope = makeEnvelope();
    const signed = await signEnvelope(adapter, signer, envelope);
    expect(signed.requestSha256).toBe(sha256Hex(canonicalStringify(envelope)));
    const serialized = JSON.stringify(signed);
    expect(serialized).not.toMatch(/mnemonic|privkey|privateKey|secret/i);
    expect(Object.keys(signed).sort()).toEqual(
      ["createdAt", "request", "requestSha256", "schemaVersion", "txBytesBase64"].sort(),
    );
  });

  it("tampered requests are rejected via hash mismatch", async () => {
    const adapter = new MockedAdapter();
    const signer = SIGNER();
    adapter.state = { address: signer.address, accountNumber: 7n, sequence: 3n, balanceBase: "1" };
    const envelope = makeEnvelope();
    const signed = await signEnvelope(adapter, signer, envelope);
    const tampered = {
      ...signed,
      request: { ...signed.request, amountBase: "999999" },
    } as unknown as SignedEnvelope;
    expect(() => validateSignedEnvelope(tampered)).toThrow(/hash mismatch/);
  });

  it("atomic writer refuses to overwrite", () => {
    const path = `test/.tmp-envelope-${process.pid}.json`;
    writeEnvelopeAtomic(path, { a: 1 });
    expect(() => writeEnvelopeAtomic(path, { a: 2 })).toThrow(/refusing to overwrite/);
    // cleanup
    unlinkSync(path);
  });
});

describe("phase separation", () => {
  it("quote never signs and never broadcasts", async () => {
    const adapter = new MockedAdapter();
    adapter.realSign = false; // any signature attempt would throw
    const signer = SIGNER();
    adapter.state = { address: signer.address, accountNumber: 7n, sequence: 3n, balanceBase: "1" };
    const envelope = await quoteTransferEnvelope(adapter, signer, {
      toAddress: OTHER(),
      amountBase: "1000",
    });
    expect(validateUnsignedEnvelope(envelope).amountBase).toBe("1000");
    expect(adapter.signDirectCalls).toBe(0);
    expect(adapter.broadcastLog).toHaveLength(0);
  });

  it("sign never broadcasts", async () => {
    const adapter = new MockedAdapter();
    const signer = SIGNER();
    adapter.state = { address: signer.address, accountNumber: 7n, sequence: 3n, balanceBase: "1" };
    const envelope = makeEnvelope();
    await signEnvelope(adapter, signer, envelope);
    expect(adapter.broadcastLog).toHaveLength(0);
  });

  it("sequence reuse in one process requires explicit confirmation", async () => {
    const adapter = new MockedAdapter();
    const signer = SIGNER();
    adapter.state = { address: signer.address, accountNumber: 7n, sequence: 3n, balanceBase: "1" };
    const envelope = makeEnvelope();
    const tracker = new NonceTracker();
    await signEnvelope(adapter, signer, envelope, { nonceTracker: tracker });
    await expect(signEnvelope(adapter, signer, envelope, { nonceTracker: tracker })).rejects.toThrow(
      SequenceReuseError,
    );
    await expect(
      signEnvelope(adapter, signer, envelope, { nonceTracker: tracker, allowSequenceReuse: true }),
    ).resolves.toBeDefined();
  });

  it("broadcast validates node chain id via adapter", async () => {
    const adapter = new MockedAdapter();
    const signer = SIGNER();
    adapter.state = { address: signer.address, accountNumber: 7n, sequence: 3n, balanceBase: "1" };
    const envelope = makeEnvelope();
    const signed = await signEnvelope(adapter, signer, envelope);
    const spy = vi.spyOn(adapter, "assertChainId");
    await broadcastEnvelope(adapter, signed);
    expect(spy).toHaveBeenCalled();
    expect(adapter.broadcastLog).toHaveLength(1);
  });

  it("expired envelope is rejected at sign time", async () => {
    const adapter = new MockedAdapter();
    const signer = SIGNER();
    adapter.state = { address: signer.address, accountNumber: 7n, sequence: 3n, balanceBase: "1" };
    adapter.height = 10_000n; // far past timeoutHeight 200
    const envelope = makeEnvelope();
    await expect(signEnvelope(adapter, signer, envelope)).rejects.toThrow(ExpiredRequestError);
    expect(adapter.signDirectCalls).toBe(0);
  });

  it("changing chainId/denom/addresses/amount/fee/sequence is rejected", async () => {
    const env = makeEnvelope() as unknown as Record<string, unknown>;
    const foreign = toBech32("cosmos", new Uint8Array(20).fill(9));
    for (const [field, value] of [
      ["chainId", "cosmoshub-4"],
      ["fromAddress", foreign],
      ["toAddress", foreign],
      ["amountBase", "0"],
      ["feeBase", "0"],
      ["sequence", "-1"],
    ] as const) {
      expect(() => validateUnsignedEnvelope({ ...env, [field]: value })).toThrow(EnvelopeError);
    }
    expect(() => validateUnsignedEnvelope({ ...env, denom: "stake" })).toThrow(/fee denom/i);
  });
});
