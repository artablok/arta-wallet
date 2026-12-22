# Arta Wallet

**Headless TypeScript adapter and CLI for Arta Quantum networks.**
By Arta Blockchain LLC. **Test-only: no mainnet signing, no real funds, no
mobile/UI wallet here.**

This repository implements the test integration described in
[arta-quantum/docs/wallet-integration.md](https://github.com/artablok/arta-quantum/blob/main/docs/wallet-integration.md)
as a `NetworkAdapter` module plus a minimal CLI, runnable against the
disposable `arta-quantum-devnet-1`.

## What it does

- Connects to a local devnet node (CometBFT RPC, default `http://127.0.0.1:26657`).
- Fetches the chain ID from the node and **hard-refuses to sign or broadcast**
  on any other network (`WrongNetworkError`).
- Validates Bech32 `arta` addresses (prefix + 20-byte payload).
- Queries account number, sequence and `uarta` balance.
- Builds `MsgSend`, runs simulation and shows fee/gas **before** signing.
- Signs `SIGN_MODE_DIRECT` — `chain_id` and `account_number` live on the
  SignDoc; sequence inside `AuthInfo`.
- Broadcasts and polls for inclusion, requiring `code == 0`.
- On sequence mismatch: re-queries account state and re-signs **only** after an
  explicit confirmation callback.
- Fee denom is strictly `uarta`; anything else is rejected.

## Quick start (against a running devnet)

Prerequisite: a running 3-validator devnet (`make devnet-up` in a local
arta-quantum clone; see its README). All keys are synthetic and disposable.

```bash
npm ci
npm run build

# node chain ID + wrong-network guard
npx tsx src/cli.ts status

# account state
npx tsx src/cli.ts balance arta1...

# build + simulate a transfer (dry-run shows fee/gas; nothing is signed)
ARTAWALLET_MNEMONIC="<synthetic devnet mnemonic>" \
  npx tsx src/cli.ts transfer arta1...receiver... 1000000

# sign + broadcast (explicit opt-in)
ARTAWALLET_MNEMONIC="<synthetic devnet mnemonic>" \
  npx tsx src/cli.ts transfer arta1...receiver... 1000000 --yes
```

## Integration run (manual)

```bash
ARTA_RPC=http://127.0.0.1:26657 \
ARTA_FAUCET_MNEMONIC="<synthetic devnet validator mnemonic>" \
npm run integration
```

The script funds a fresh synthetic account, performs a wallet-to-wallet
transfer between two fresh synthetic accounts, verifies balances and writes a
**keyless** `integration-report.txt`. The same flow runs in CI via the manual
`devnet-integration` workflow.

## Repository layout

- `src/adapter.ts` — `NetworkAdapter` boundary (chains plug in as new adapters)
- `src/arta-quantum-devnet.ts` — `ArtaQuantumDevnetAdapter` implementation
- `src/signer.ts` — in-memory mnemonic/ephemeral signers (SIGN_MODE_DIRECT)
- `src/validate.ts`, `src/bech32.ts` — pure validation helpers
- `src/cli.ts` — headless CLI
- `scripts/integration.ts` — manual devnet integration run
- `test/` — unit tests (no network required)
- `docs/adr/` — dependency decisions

## Safety rules

- Synthetic, disposable keys only; mnemonics enter via environment variables
  and are never written to the repo, logs or artifacts.
- No mainnet, no public testnet, no real funds.
- Decisions recorded in `docs/adr/`; current state in `docs/STATUS.md`.

## License

Apache-2.0, see [LICENSE](LICENSE). Copyright 2026 Arta Blockchain LLC.
