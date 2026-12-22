# ADR-001: Arta Wallet dependencies and connection model

- **Status:** accepted (2026-12-22; versions synchronized 2026-12-22)
- **Author:** Arta Blockchain
- **Scope:** headless TypeScript adapter + CLI for the Arta Quantum devnet slice

## Decision

| Concern                | Choice                                                                                                                               | Version                         |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------- |
| Language/runtime       | TypeScript (strict) on Node.js                                                                                                       | TS 5.7, engines.node >= 22.12.0 |
| Cosmos SDK client      | `@cosmjs/*` (stargate, proto-signing, tendermint-rpc, crypto, encoding, math)                                                        | 0.39.0 (exact)                  |
| Protobuf message types | `cosmjs-types`                                                                                                                       | 0.11.0 (exact)                  |
| Transport              | CometBFT RPC endpoint (`http://127.0.0.1:26657`) for status, gRPC-web queries (account/balance/simulate), tx broadcast and tx lookup | —                               |
| Unit tests             | vitest (in-process, no network)                                                                                                      | 5.1.2                           |
| Node types             | `@types/node`                                                                                                                        | 26.6.12                         |
| CLI/dev runner         | tsx                                                                                                                                  | 4.23.16                         |
| Format/lint            | prettier + typescript-eslint                                                                                                         | 3.10.3 / 8.77.0 (eslint 9.17.0) |

## Rationale

- **@cosmjs is the maintained, widely reviewed TypeScript stack for Cosmos
  chains.** It implements exactly the primitives this spec needs: Tendermint
  RPC client, gRPC-web query transport, protobuf Registry/TxBody/AuthInfo
  encoding, SIGN_MODE_DIRECT signing envelopes, secp256k1 and BIP39 HD wallets.
  Writing these against raw protobuf/gRPC would duplicate audited code.
- **CometBFT RPC as the single transport** keeps the wallet independent of
  node REST config: the SDK node answers gRPC-web queries through its RPC
  endpoint, so no `app.toml` changes are needed on the devnet harness.
- **Signing stays in our module.** The adapter builds the SignDoc itself
  (`body_bytes`, `auth_info_bytes`, `chain_id`, `account_number`); signer
  objects only produce signatures. Chain-ID enforcement happens before any
  signature exists.
- **vitest over a custom runner** for first-class TS + mocking without a
  compile step in tests.

## Alternatives considered

- **Raw gRPC (no cosmjs):** full control but a large unreviewed surface;
  rejected.
- **LCD/REST queries via node API server:** requires enabling `api` in node
  config; the RPC transport avoids that coupling.
- **Node's built-in test runner:** viable, but vitest gives better TS error
  surfacing and mocking for the same cost.

## Consequences

- Dependency upgrades only via ADR review; versions pinned exactly in
  `package.json` with a committed lockfile (`npm ci` everywhere).
- No browser/mobile bundling is in scope; nothing here depends on DOM APIs.

## Update policy

1. Patch/minor bumps of dev tooling (prettier, eslint, vitest, tsx,
   typescript): routine PR, CI must stay green, no ADR needed.
2. Any bump of `@cosmjs/*` or `cosmjs-types` (even patch): dedicated PR with
   a note in this ADR's version table and a manual devnet-integration run —
   their API surface changed between 0.32 and 0.39 (signature encodings,
   `broadcastTxSync` return type, gRPC-web paths) and is pinned deliberately.
3. Node engine changes: PR updating `engines.node`, the CI setup and this ADR
   together.
4. Security fixes: expedited PR, same evidence standards, integration run
   before merge when the changed code path touches signing or transport.
