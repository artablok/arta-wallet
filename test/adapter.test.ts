import { describe, expect, it } from "vitest";

import { WrongNetworkError, type AccountState } from "../src/adapter.js";
import { toBech32 } from "@cosmjs/encoding";
import { ArtaQuantumDevnetAdapter } from "../src/arta-quantum-devnet.js";

/** Adapter with the network seam stubbed — pure unit tests, no node. */
class StubbedAdapter extends ArtaQuantumDevnetAdapter {
  override async nodeChainId(): Promise<string> {
    return this.stubbedChainId;
  }
  stubbedChainId = "arta-quantum-devnet-1";

  override async getAccountState(address: string): Promise<AccountState> {
    this.validateAddress(address);
    return { address, accountNumber: 7n, sequence: 3n, balanceBase: "500000000" };
  }
}

describe("chain ID enforcement", () => {
  it("passes when the node matches the expected chain ID", async () => {
    const adapter = new StubbedAdapter();
    await expect(adapter.assertChainId()).resolves.toBeUndefined();
  });

  it("refuses signing/broadcast on the wrong network", async () => {
    const adapter = new StubbedAdapter();
    adapter.stubbedChainId = "cosmoshub-4";
    await expect(adapter.assertChainId()).rejects.toThrow(WrongNetworkError);
    await expect(adapter.assertChainId()).rejects.toThrow(/chain ID "arta-quantum-devnet-1"/);
  });
});

describe("transfer construction", () => {
  it("builds an unsigned transfer with account state", async () => {
    const adapter = new StubbedAdapter();
    const alice = adapter.createSyntheticAccount();
    const bob = adapter.createSyntheticAccount();
    const unsigned = await adapter.buildTransfer({
      fromAddress: alice.address,
      toAddress: bob.address,
      amountBase: "1000000",
    });
    expect(unsigned.accountNumber).toBe(7n);
    expect(unsigned.sequence).toBe(3n);
    const msgs = adapter.buildTransferMessages(unsigned);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.typeUrl).toBe("/cosmos.bank.v1beta1.MsgSend");
  });

  it("rejects foreign addresses and bad amounts", async () => {
    const adapter = new StubbedAdapter();
    const alice = adapter.createSyntheticAccount();
    const bob = adapter.createSyntheticAccount();
    await expect(
      adapter.buildTransfer({
        fromAddress: alice.address,
        toAddress: toBech32("cosmos", new Uint8Array(20).fill(1)),
        amountBase: "1",
      }),
    ).rejects.toThrow(/prefix mismatch/);
    await expect(
      adapter.buildTransfer({ fromAddress: alice.address, toAddress: bob.address, amountBase: "0" }),
    ).rejects.toThrow(/must be > 0/);
  });

  it("rejects signing with a mismatched key", async () => {
    const adapter = new StubbedAdapter();
    const alice = adapter.createSyntheticAccount();
    const bob = adapter.createSyntheticAccount();
    const unsigned = await adapter.buildTransfer({
      fromAddress: alice.address,
      toAddress: bob.address,
      amountBase: "1000",
    });
    await expect(
      adapter.sign(
        unsigned,
        { gasLimit: 87_548n, feeBase: "5000", gasPriceBase: "0.057", feeDenom: "uarta" },
        bob,
      ),
    ).rejects.toThrow(/does not match fromAddress/);
  });
});
