import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { toBech32 } from "@cosmjs/encoding";
import { describe, expect, it } from "vitest";

import { FaucetDeniedError, FaucetPolicy, loadFaucetState } from "../src/faucet.js";

const ADDR_A = toBech32("arta", new Uint8Array(20).fill(0xaa));
const ADDR_B = toBech32("arta", new Uint8Array(20).fill(0xbb));
const T0 = new Date("2026-12-22T12:00:00Z");

function stateWith(grants: Array<{ address: string; at: Date }>) {
  return {
    grants: grants.map((g) => ({ address: g.address, amountBase: "1000000", at: g.at.toISOString() })),
  };
}

describe("FaucetPolicy", () => {
  it("allows a first grant", () => {
    const policy = new FaucetPolicy();
    expect(() => policy.evaluate({ grants: [] }, ADDR_A, "1000000", T0)).not.toThrow();
  });

  it("denies a second grant to the same address within 24h", () => {
    const policy = new FaucetPolicy();
    const state = stateWith([{ address: ADDR_A, at: T0 }]);
    const later = new Date(T0.getTime() + 60 * 60 * 1000);
    expect(() => policy.evaluate(state, ADDR_A, "1000000", later)).toThrow(FaucetDeniedError);
    expect(() => policy.evaluate(state, ADDR_A, "1000000", later)).toThrow(/within 24h/);
  });

  it("allows the same address again after the cooldown", () => {
    const policy = new FaucetPolicy();
    const state = stateWith([{ address: ADDR_A, at: T0 }]);
    const after = new Date(T0.getTime() + 25 * 60 * 60 * 1000);
    expect(() => policy.evaluate(state, ADDR_A, "1000000", after)).not.toThrow();
  });

  it("enforces the global daily limit", () => {
    const policy = new FaucetPolicy({ dailyLimit: 2 });
    const state = stateWith([
      { address: ADDR_A, at: new Date(T0.getTime() - 60 * 1000) },
      { address: ADDR_B, at: new Date(T0.getTime() - 30 * 1000) },
    ]);
    const third = toBech32("arta", new Uint8Array(20).fill(0xcc));
    expect(() => policy.evaluate(state, third, "1000000", T0)).toThrow(/daily grant limit/);
  });

  it("enforces the per-grant cap and rejects bad amounts", () => {
    const policy = new FaucetPolicy();
    expect(() => policy.evaluate({ grants: [] }, ADDR_A, "10000001", T0)).toThrow(FaucetDeniedError);
    expect(() => policy.evaluate({ grants: [] }, ADDR_A, "0", T0)).toThrow();
  });

  it("granted() records and prune() drops entries past retention", () => {
    const policy = new FaucetPolicy({ cooldownMs: 26 * 60 * 60 * 1000 });
    let state = policy.granted({ grants: [] }, ADDR_A, "1000000", T0);
    expect(state.grants).toHaveLength(1);
    const future = new Date(T0.getTime() + 27 * 60 * 60 * 1000);
    state = policy.granted(state, ADDR_B, "1000000", future);
    state = policy.prune(state, future);
    expect(state.grants).toHaveLength(1);
    expect(state.grants[0]?.address).toBe(ADDR_B);
  });
});

describe("faucet state file", () => {
  it("loads missing state as empty and validates shape", () => {
    const dir = mkdtempSync(join(tmpdir(), "arta-faucet-"));
    const path = join(dir, "state.json");
    expect(loadFaucetState(path).grants).toHaveLength(0);
    writeFileSync(
      path,
      JSON.stringify({ grants: [{ address: ADDR_A, amountBase: "1", at: T0.toISOString() }] }),
    );
    expect(loadFaucetState(path).grants).toHaveLength(1);
    writeFileSync(path, JSON.stringify({ nope: true }));
    expect(() => loadFaucetState(path)).toThrow(/corrupted/);
    rmSync(dir, { recursive: true, force: true });
  });

  it("state file round-trips addresses", () => {
    const dir = mkdtempSync(join(tmpdir(), "arta-faucet-"));
    const path = join(dir, "state.json");
    writeFileSync(path, JSON.stringify({ grants: [] }));
    const loaded = loadFaucetState(path);
    const policy = new FaucetPolicy();
    const next = policy.granted(loaded, ADDR_A, "1000000", T0);
    writeFileSync(path, JSON.stringify(next));
    expect(JSON.parse(readFileSync(path, "utf8")).grants).toHaveLength(1);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("testnet adapter identity", () => {
  it("pins the public testnet chain ID", async () => {
    const { ArtaQuantumPublicTestnetAdapter } = await import("../src/arta-quantum-testnet.js");
    const adapter = new ArtaQuantumPublicTestnetAdapter();
    expect(adapter.metadata.chainId).toBe("arta-quantum-testnet-1");
    expect(adapter.metadata.bech32Prefix).toBe("arta");
    expect(adapter.metadata.baseDenom).toBe("uarta");
    expect(adapter.metadata.decimals).toBe(6);
  });

  it("still rejects identity overrides on the testnet adapter", async () => {
    const { ArtaQuantumPublicTestnetAdapter } = await import("../src/arta-quantum-testnet.js");
    const { DevnetIdentityError } = await import("../src/arta-quantum-devnet.js");
    expect(() => new ArtaQuantumPublicTestnetAdapter({ metadata: { chainId: "other" } } as never)).toThrow(
      DevnetIdentityError,
    );
  });
});
