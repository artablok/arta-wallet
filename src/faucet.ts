/**
 * Testnet faucet: rate-limited uarta grants via the offline envelope flow.
 *
 * Policy (defaults):
 *   - one grant per recipient address per 24 h;
 *   - a global daily cap on the number of grants (default 1000);
 *   - a per-grant amount cap (default 1,000,000 uarta).
 *
 * State lives in a small JSON file written atomically with mode 0600 —
 * no database, no web server. The faucet wallet mnemonic enters only via
 * the ARTAWALLET_MNEMONIC environment variable and is never logged.
 */

import { existsSync, readFileSync } from "node:fs";

import { ArtaQuantumPublicTestnetAdapter } from "./arta-quantum-testnet.js";
import { createMnemonicSigner, type TxSigner } from "./signer.js";
import { EnvelopeError, writeEnvelopeAtomic } from "./envelope.js";
import { validateAmountBase, validateBech32Address } from "./validate.js";
import { broadcastEnvelope, confirmEnvelope, quoteTransferEnvelope, signEnvelope } from "./offline.js";

export const FAUCET_DEFAULT_AMOUNT = "1000000";
export const FAUCET_DEFAULT_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const FAUCET_DEFAULT_DAILY_LIMIT = 1000;
export const FAUCET_MAX_GRANT = "10000000";

export class FaucetDeniedError extends Error {
  constructor(readonly reason: string) {
    super(`faucet denied: ${reason}`);
    this.name = "FaucetDeniedError";
  }
}

interface GrantRecord {
  readonly address: string;
  readonly amountBase: string;
  readonly at: string;
}

interface FaucetState {
  grants: GrantRecord[];
}

export class FaucetPolicy {
  constructor(
    private readonly options: {
      readonly cooldownMs?: number;
      readonly dailyLimit?: number;
      readonly maxGrantBase?: string;
    } = {},
  ) {}

  private get cooldownMs(): number {
    return this.options.cooldownMs ?? FAUCET_DEFAULT_COOLDOWN_MS;
  }

  private get dailyLimit(): number {
    return this.options.dailyLimit ?? FAUCET_DEFAULT_DAILY_LIMIT;
  }

  private get maxGrant(): bigint {
    return BigInt(this.options.maxGrantBase ?? FAUCET_MAX_GRANT);
  }

  /** Decide whether a grant is allowed. Pure — no state mutation. */
  evaluate(state: FaucetState, address: string, amountBase: string, now: Date): void {
    validateBech32Address(address, "arta");
    let amount: bigint;
    try {
      amount = validateAmountBase(amountBase, this.maxGrant);
    } catch {
      throw new FaucetDeniedError(`amount ${amountBase} exceeds per-grant cap ${this.maxGrant.toString()}`);
    }
    if (amount > this.maxGrant) {
      throw new FaucetDeniedError(`amount ${amountBase} exceeds per-grant cap ${this.maxGrant.toString()}`);
    }
    const cutoff = now.getTime() - this.cooldownMs;
    const dayCutoff = now.getTime() - 24 * 60 * 60 * 1000;
    let dayCount = 0;
    for (const grant of state.grants) {
      const at = Date.parse(grant.at);
      if (at >= dayCutoff) dayCount += 1;
      if (grant.address === address && at >= cutoff) {
        throw new FaucetDeniedError(`address ${address} already received a grant within 24h`);
      }
    }
    if (dayCount >= this.dailyLimit) {
      throw new FaucetDeniedError(`daily grant limit ${this.dailyLimit} reached`);
    }
  }

  /** Record a granted transfer. */
  granted(state: FaucetState, address: string, amountBase: string, now: Date): FaucetState {
    return {
      grants: [...state.grants, { address, amountBase, at: now.toISOString() }],
    };
  }

  /** Prune entries older than the retention window to keep state small. */
  prune(state: FaucetState, now: Date): FaucetState {
    const retention = Math.max(this.cooldownMs, 24 * 60 * 60 * 1000) + 60 * 1000;
    const cutoff = now.getTime() - retention;
    return { grants: state.grants.filter((g) => Date.parse(g.at) >= cutoff) };
  }
}

export function loadFaucetState(path: string): FaucetState {
  if (!existsSync(path)) return { grants: [] };
  const parsed = JSON.parse(readFileSync(path, "utf8")) as FaucetState;
  if (!Array.isArray(parsed.grants)) throw new EnvelopeError("faucet state corrupted: grants missing");
  return parsed;
}

/** Full grant flow: policy check -> quote -> sign -> broadcast -> confirm. */
export async function grantFaucet(params: {
  readonly toAddress: string;
  readonly amountBase?: string;
  readonly statePath: string;
  readonly policy?: FaucetPolicy;
  readonly now?: Date;
  readonly signer: TxSigner;
  readonly rpcUrl?: string;
}): Promise<{ txHash: string; height: bigint; statePath: string }> {
  const now = params.now ?? new Date();
  const amount = params.amountBase ?? FAUCET_DEFAULT_AMOUNT;
  const policy = params.policy ?? new FaucetPolicy();

  const adapter = new ArtaQuantumPublicTestnetAdapter({ metadata: { rpcUrl: params.rpcUrl } });
  await adapter.assertChainId();

  const state = loadFaucetState(params.statePath);
  policy.evaluate(state, params.toAddress, amount, now);

  const envelope = await quoteTransferEnvelope(adapter, params.signer, {
    toAddress: params.toAddress,
    amountBase: amount,
    memo: "arta testnet faucet",
  });
  const signed = await signEnvelope(adapter, params.signer, envelope);
  const { txHash } = await broadcastEnvelope(adapter, signed);
  const { height } = await confirmEnvelope(adapter, txHash);

  const next = policy.granted(policy.prune(state, now), params.toAddress, amount, now);
  writeEnvelopeAtomic(params.statePath, next);
  return { txHash, height, statePath: params.statePath };
}

export { createMnemonicSigner };
