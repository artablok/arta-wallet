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
- Signs `SIGN_MODE_DIRECT` â€” `chain_id` and `account_number` live on the
  SignDoc; sequence inside `AuthInfo`.
- Broadcasts and polls for inclusion, requiring `code == 0`.
- On sequence mismatch (online helper): re-queries account state and re-signs
  **only** after an explicit confirmation callback. The offline envelope path
  has no automatic retry at all.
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

## Offline transaction phases (quote â†’ sign â†’ broadcast â†’ confirm)

The transaction lifecycle splits into independent, file-based phases.
Envelopes are versioned JSON, strictly validated, hash-linked
(`requestSha256`), bounded by `timeoutHeight`, and carry no secrets.
Files are written atomically with mode 0600 and never overwritten.

```bash
# 1. quote: build + simulate, write the unsigned envelope (no signing)
ARTAWALLET_MNEMONIC="<synthetic mnemonic>" npx tsx src/cli.ts quote \
  --to arta1...receiver... --amount 400000 --out tx.quote.json

# 2. sign: validate schema + devnet constants + expiry, sign SIGN_MODE_DIRECT
ARTAWALLET_MNEMONIC="<synthetic mnemonic>" npx tsx src/cli.ts sign \
  --in tx.quote.json --out tx.signed.json

# 3. broadcast: re-validate node chain ID + expiry, submit TxRaw
npx tsx src/cli.ts broadcast --in tx.signed.json

# 4. confirm: wait for inclusion, require code == 0
npx tsx src/cli.ts confirm --txhash <hash from broadcast>
```

Safety properties enforced by the envelope module and covered by unit tests:

- unknown envelope fields and wrong chain/denom/addresses/amount/fee are rejected;
- a tampered request is detected via `requestSha256`;
- expired requests (past `timeoutHeight`) are refused before signing and broadcasting;
- re-signing the same account+sequence in one process requires an explicit
  `--allow-sequence-reuse`; automatic sequence retry is impossible;
- quote never signs, sign never broadcasts.

## Integration run (manual)

```bash
ARTA_RPC=http://127.0.0.1:26657 \
ARTA_FAUCET_MNEMONIC="<synthetic devnet validator mnemonic>" \
npm run integration
```

The script funds a fresh synthetic account and pays another fresh synthetic
account through the full quote â†’ sign â†’ broadcast â†’ confirm flow, verifies
balances and writes a **keyless** `integration-report.txt`. The same flow runs
in CI via the manual `devnet-integration` workflow.

## Testnet faucet (CLI, no web server)

```bash
ARTAWALLET_MNEMONIC="<synthetic testnet faucet mnemonic>"   npx tsx src/cli.ts faucet --to arta1...recipient... --amount 1000000
```

Policy: one grant per address per 24 h, global daily cap (1000 grants),
per-grant cap (10,000,000 uarta). State lives in `faucet-state.json`
(atomic, mode 0600, gitignored). The grant runs through the full offline
envelope flow against `arta-quantum-testnet-1` â€” wrong network refused.

## Web prototype (read-only)

`web/` holds a static prototype (vanilla JS + Tailwind CDN):

- `index.html` ï¿½ landing placeholder for the future `artaquantum.*` domain;
- `explorer.html` ï¿½ type an `arta1...` address to see balance, sequence and
  recent transactions via a node's REST API (`[api]` must be enabled on the
  node; the endpoint is stored in your browser only). **No private keys ever
  enter the browser** ï¿½ the prototype only calls read-only endpoints.

Deploy to Netlify (free tier): push the repo, then either drag the `web/`
folder onto app.netlify.com/drop, or:

```bash
npm i -g netlify-cli
netlify deploy --prod --dir=web        # uses netlify.toml (publish = "web")
```

Point `artaquantum.*` DNS at the Netlify site once the domain is registered.

## Repository layout

- `src/adapter.ts` â€” `NetworkAdapter` boundary (chains plug in as new adapters)
- `src/arta-quantum-devnet.ts` â€” `ArtaQuantumDevnetAdapter` implementation
- `src/signer.ts` â€” in-memory mnemonic/ephemeral signers (SIGN_MODE_DIRECT)
- `src/validate.ts`, `src/bech32.ts` â€” pure validation helpers
- `src/envelope.ts` â€” versioned envelopes, hashing, nonce tracker, atomic IO
- `src/offline.ts` â€” quote/sign/broadcast/confirm phase functions
- `src/cli.ts` â€” headless CLI
- `scripts/integration.ts` â€” manual devnet integration run
- `test/` â€” unit tests (no network required)
- `docs/adr/` â€” dependency and envelope decisions

## Safety rules

- Synthetic, disposable keys only; mnemonics enter via environment variables
  and are never written to the repo, logs or artifacts.
- No mainnet, no public testnet, no real funds.
- Decisions recorded in `docs/adr/`; current state in `docs/STATUS.md`.

## License

Apache-2.0, see [LICENSE](LICENSE). Copyright 2026 Arta Blockchain LLC.
