import { describe, expect, it, vi } from "vitest";

import type { AccountState, Confirmation, FeeQuote, UnsignedTransfer } from "../src/adapter.js";
import type { ArtaQuantumAdapterOptions } from "../src/arta-quantum-devnet.js";
import {
  ArtaQuantumDevnetAdapter,
  DevnetIdentityError,
  SDK_CODE_INVALID_SEQUENCE,
  millibaseToDecimal,
  quoteFee,
} from "../src/arta-quantum-devnet.js";
import { createRawKeySigner, type TxSigner } from "../src/signer.js";

class MockedAdapter extends ArtaQuantumDevnetAdapter {
  override async nodeChainId(): Promise<string> {
    return "arta-quantum-devnet-1";
  }

  state: AccountState = { address: "", accountNumber: 7n, sequence: 3n, balanceBase: "1000000" };
  confirmations: Confirmation[] = [];
  signCalls: UnsignedTransfer[] = [];
  broadcastCount = 0;

  override async getAccountState(address: string): Promise<AccountState> {
    this.validateAddress(address);
    return { ...this.state, address };
  }

  override async estimateFee(unsigned: UnsignedTransfer, _signer?: TxSigner): Promise<FeeQuote> {
    void unsigned;
    void _signer;
    return { gasLimit: 87_548n, feeBase: "5000", gasPriceBase: "0.057", feeDenom: "uarta" };
  }

  override async sign(unsigned: UnsignedTransfer, fee: FeeQuote, signer: TxSigner): Promise<Uint8Array> {
    this.signCalls.push({ ...unsigned });
    return super.sign(unsigned, fee, signer);
  }

  override async broadcast(_signedTx: Uint8Array): Promise<{ txHash: string; accepted: boolean }> {
    this.broadcastCount += 1;
    return { txHash: `MOCK-${this.broadcastCount}`, accepted: true };
  }

  override async confirm(_txHash: string): Promise<Confirmation> {
    const next = this.confirmations.shift();
    if (!next) throw new Error("test ran out of scripted confirmations");
    return next;
  }
}

function okTx(hash = "MOCK"): Confirmation {
  return { txHash: hash, height: 10n, code: 0, success: true };
}

function sequenceTx(hash = "MOCK32"): Confirmation {
  return { txHash: hash, height: 11n, code: SDK_CODE_INVALID_SEQUENCE, success: false };
}

describe("devnet-only identity guard", () => {
  it("rejects overriding chainId before any network activity", () => {
    expect(
      () =>
        new ArtaQuantumDevnetAdapter({ metadata: { chainId: "cosmoshub-4" } } as ArtaQuantumAdapterOptions),
    ).toThrow(DevnetIdentityError);
    expect(
      () =>
        new ArtaQuantumDevnetAdapter({ metadata: { chainId: "cosmoshub-4" } } as ArtaQuantumAdapterOptions),
    ).toThrow(/devnet-only/);
  });

  it("rejects overriding bech32 prefix and base denom", () => {
    expect(
      () =>
        new ArtaQuantumDevnetAdapter({ metadata: { bech32Prefix: "cosmos" } } as ArtaQuantumAdapterOptions),
    ).toThrow(DevnetIdentityError);
    expect(
      () => new ArtaQuantumDevnetAdapter({ metadata: { baseDenom: "stake" } } as ArtaQuantumAdapterOptions),
    ).toThrow(DevnetIdentityError);
  });

  it("still allows rpcUrl and gas price overrides", () => {
    const adapter = new ArtaQuantumDevnetAdapter({
      metadata: { rpcUrl: "http://127.0.0.1:9999" },
      gasPriceMillibase: 100n,
    });
    expect(adapter.metadata.chainId).toBe("arta-quantum-devnet-1");
    expect(adapter.metadata.rpcUrl).toBe("http://127.0.0.1:9999");
  });

  it("pins constants", () => {
    const adapter = new ArtaQuantumDevnetAdapter();
    expect(adapter.metadata.chainId).toBe("arta-quantum-devnet-1");
    expect(adapter.metadata.bech32Prefix).toBe("arta");
    expect(adapter.metadata.baseDenom).toBe("uarta");
  });
});

describe("sequence-mismatch retry policy", () => {
  it("a) approval=false produces no second signature", async () => {
    const adapter = new MockedAdapter();
    const signer = createRawKeySigner(new Uint8Array(32).fill(0x11), "arta");
    const to = createRawKeySigner(new Uint8Array(32).fill(0x22), "arta").address;
    adapter.state = { address: signer.address, accountNumber: 7n, sequence: 3n, balanceBase: "1" };
    adapter.confirmations = [sequenceTx(), okTx()];
    const confirmRetry = vi.fn().mockResolvedValue(false);

    await expect(
      adapter.transferWithRetry({ signer, toAddress: to, amountBase: "1000", confirmRetry }),
    ).rejects.toThrow(/sequence mismatch/i);
    expect(adapter.signCalls).toHaveLength(1);
    expect(adapter.broadcastCount).toBe(1);
    expect(confirmRetry).toHaveBeenCalledTimes(1);
  });

  it("b) approval=true re-signs with fresh accountNumber AND sequence", async () => {
    const adapter = new MockedAdapter();
    const signer = createRawKeySigner(new Uint8Array(32).fill(0x11), "arta");
    const to = createRawKeySigner(new Uint8Array(32).fill(0x22), "arta").address;
    adapter.state = { address: signer.address, accountNumber: 7n, sequence: 3n, balanceBase: "1" };
    adapter.confirmations = [sequenceTx(), okTx()];
    const confirmRetry = vi.fn().mockResolvedValue(true);

    // The node reports new account state only after the first code 32.
    const originalConfirm = adapter.confirm.bind(adapter);
    let refreshed = false;
    adapter.confirm = async (txHash: string): Promise<Confirmation> => {
      const c = await originalConfirm(txHash);
      if (c.code === SDK_CODE_INVALID_SEQUENCE && !refreshed) {
        refreshed = true;
        adapter.state = { address: signer.address, accountNumber: 9n, sequence: 4n, balanceBase: "1" };
      }
      return c;
    };

    await adapter.transferWithRetry({ signer, toAddress: to, amountBase: "1000", confirmRetry });
    expect(adapter.signCalls).toHaveLength(2);
    const [first, second] = adapter.signCalls;
    expect(first?.sequence).toBe(3n);
    expect(second?.sequence).toBe(4n);
    expect(second?.accountNumber).toBe(9n);
  });

  it("c) a second code 32 does not loop forever", async () => {
    const adapter = new MockedAdapter();
    const signer = createRawKeySigner(new Uint8Array(32).fill(0x11), "arta");
    const to = createRawKeySigner(new Uint8Array(32).fill(0x22), "arta").address;
    adapter.state = { address: signer.address, accountNumber: 7n, sequence: 3n, balanceBase: "1" };
    adapter.confirmations = [sequenceTx("A"), sequenceTx("B")];
    const confirmRetry = vi.fn().mockResolvedValue(true);

    await expect(
      adapter.transferWithRetry({ signer, toAddress: to, amountBase: "1000", confirmRetry }),
    ).rejects.toThrow(/sequence mismatch/i);
    expect(adapter.broadcastCount).toBe(2);
    expect(confirmRetry).toHaveBeenCalledTimes(1);
    expect(adapter.signCalls).toHaveLength(2);
  });
});

describe("fee quote correctness", () => {
  it("millibaseToDecimal formats gas prices", () => {
    expect(millibaseToDecimal(57n)).toBe("0.057");
    expect(millibaseToDecimal(100n)).toBe("0.1");
    expect(millibaseToDecimal(1000n)).toBe("1");
  });

  it("custom gas price flows into FeeQuote and stays devnet-pinned", () => {
    const fee = quoteFee(100_000, 100n);
    expect(fee.gasPriceBase).toBe("0.1");
    expect(fee.feeDenom).toBe("uarta");
    expect(fee.gasLimit).toBe(130_001n);
    expect(fee.feeBase).toBe("13000");
    const pinned = new ArtaQuantumDevnetAdapter({ gasPriceMillibase: 100n });
    expect(pinned.metadata.chainId).toBe("arta-quantum-devnet-1");
  });

  it("signing rejects a foreign fee denom", async () => {
    const stub = new MockedAdapter();
    const signer = createRawKeySigner(new Uint8Array(32).fill(0x11), "arta");
    const to = createRawKeySigner(new Uint8Array(32).fill(0x22), "arta").address;
    const unsigned = await stub.buildTransfer({
      fromAddress: signer.address,
      toAddress: to,
      amountBase: "1000",
    });
    await expect(
      stub.sign(
        unsigned,
        { gasLimit: 87_548n, feeBase: "5000", gasPriceBase: "0.057", feeDenom: "stake" },
        signer,
      ),
    ).rejects.toThrow(/fee denom/i);
  });
});

describe("dry-run regression", () => {
  it("buildTransfer + estimateFee never sign or broadcast", async () => {
    const stub = new MockedAdapter();
    const signer = createRawKeySigner(new Uint8Array(32).fill(0x11), "arta");
    const signDirectSpy = vi.spyOn(signer, "signDirect");
    const to = createRawKeySigner(new Uint8Array(32).fill(0x22), "arta").address;

    const unsigned = await stub.buildTransfer({
      fromAddress: signer.address,
      toAddress: to,
      amountBase: "1000",
    });
    const fee = await stub.estimateFee(unsigned, signer);

    expect(fee.feeBase).toBe("5000");
    expect(signDirectSpy).not.toHaveBeenCalled();
    expect(stub.broadcastCount).toBe(0);
    expect(stub.signCalls).toHaveLength(0);
  });
});
