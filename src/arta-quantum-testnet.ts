/**
 * ArtaQuantumPublicTestnetAdapter — headless adapter for the Arta Quantum
 * public testnet (`arta-quantum-testnet-1`). Same code and the same
 * devnet-style hardening as the devnet adapter; only the pinned chain
 * identity differs. No mainnet support exists.
 */

import {
  ArtaQuantumDevnetAdapter,
  TESTNET_IDENTITY,
  type ArtaQuantumAdapterOptions,
} from "./arta-quantum-devnet.js";

export class ArtaQuantumPublicTestnetAdapter extends ArtaQuantumDevnetAdapter {
  protected static override readonly identity = TESTNET_IDENTITY;

  constructor(options: ArtaQuantumAdapterOptions = {}) {
    super(options);
  }
}
