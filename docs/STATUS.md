# Project status

**Owner:** Arta Blockchain LLC
**Last updated:** 2026-12-22 — M5 devnet vertical slice implemented

## Scope

Headless TypeScript adapter + minimal CLI for Arta Quantum, per
arta-quantum/docs/wallet-integration.md. **Test-only:** no mainnet signing,
no real funds, no UI wallet, no mobile app.

## State

| Item                                     | State                                                                                                            |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| NetworkAdapter boundary                  | done (`src/adapter.ts`)                                                                                          |
| ArtaQuantumDevnetAdapter                 | done (`src/arta-quantum-devnet.ts`)                                                                              |
| Chain-ID hard check (WrongNetworkError)  | done — before any signing/broadcast                                                                              |
| Bech32 `arta` validation                 | done — prefix + 20-byte payload (own decoder)                                                                    |
| account/sequence/uarta balance queries   | done — via CometBFT RPC gRPC-web transport                                                                       |
| MsgSend build + simulation + fee display | done — fee strictly `uarta` (0.057 uarta/gas default)                                                            |
| SIGN_MODE_DIRECT signing                 | done — `chain_id`/`account_number` on SignDoc; sequence in AuthInfo                                              |
| Broadcast + inclusion (`code == 0`)      | done                                                                                                             |
| Sequence-mismatch policy                 | done — deliver code 32 → refresh state → re-sign only after explicit `confirmRetry` approval                     |
| In-memory keys only                      | done — mnemonic via env, ephemeral synthetic accounts; nothing persisted or logged                               |
| Unit CI                                  | green (24 tests: chain-ID, address, fee denom, amount/gas boundaries, signer determinism, transfer construction) |
| Local integration run                    | PASS (2026-12-22, `integration-reports/2026-12-22-local-devnet.txt`)                                             |
| CI integration run                       | PASS (2026-12-22, workflow_dispatch run 50989083993: chain verified, fund/spend code=0, bob=400000 uarta)        |

## Integration facts (local run, 2026-12-22)

- chain `arta-quantum-devnet-1` verified against node RPC
- faucet → synthetic alice: 1,000,000 uarta, tx code 0 (height 151)
- alice → synthetic bob: 400,000 uarta, tx code 0 (height 153)
- bob final balance exactly 400,000 uarta; alice 594,421 uarta after fee
- report contains addresses and tx hashes only — no keys

## Hardening (M5a, 2026-12-22, PR #2)

- Adapter rejects chainId/bech32Prefix/baseDenom overrides at construction
  (DevnetIdentityError); only rpcUrl/gasPriceMillibase are configurable.
- Sequence retry refreshes accountNumber AND sequence; no infinite loop on
  repeated code 32.
- FeeQuote.gasPriceBase reflects the configured gas price; feeDenom verified
  before signing.
- integration.yml pins arta-quantum to commit 386c51e094309aad2c2ac2459404382d33c62161
  via a workflow input (default = that SHA).
- ADR-001 dependencies document present with versions and update policy.

## Offline envelope (M6, 2026-12-22, PR #4)

- Versioned unsigned envelope (16 fields, strict, unknown fields rejected);
  signed envelope = request + requestSha256 + txBytesBase64, no secrets.
- CLI phases: quote (never signs), sign (never broadcasts), broadcast
  (re-checks node chain ID + expiry), confirm (code == 0).
- timeoutHeight enforced before signing/broadcasting; nonce reuse in one
  process requires explicit confirmation; no automatic sequence retry.
- Envelope files: atomic, mode 0600, never overwritten; artifacts gitignored.
- Text hygiene CI check: all tracked files valid UTF-8, no U+FFFD.

## Testnet faucet (M6/PR2, 2026-12-22, PR #6)

- `ArtaQuantumPublicTestnetAdapter` pinned to arta-quantum-testnet-1;
  `faucet` CLI: 1 grant/address/24h, daily cap 1000, per-grant cap 10 uarta;
  state file atomic 0600; mnemonic via env only; offline envelope flow.
- Unit: 58/58 green (10 new faucet tests); CI PR #6 green.

## Web prototype (PR4, 2026-12-22, PR #8)

- `web/`: static read-only prototype — landing placeholder for artaquantum.*
  and arta1 address explorer (balance/sequence/recent txs via node REST).
- No keys in the browser; netlify.toml publish=web + security headers.
- CI PR #8 green (58/58 unit tests).

## Web mainnet update (2026-12-23, PR #10)

- Landing switched to the running mainnet `arta-quantum-1` (December 2026):
  live LCD stats (height / bonded validators / uarta supply), connect
  section (endpoints LCD: https://api.artaquantum.com (public HTTPS). RPC: not exposed publicly; operators use the node directly., min gas
  0.057uarta), explorer/GitHub buttons.
- Explorer defaults to the public LCD; per arta1 address: liquid balance,
  staked per validator, rewards per validator, recent txs (sender query,
  recipient fallback). Read-only, no keys in the browser.
- Verified live pre-merge: height 10202, 3 bonded validators, uarta-only
  supply. CI PR #10 green.

## Web coin rename (2026-12-23, PR #12)

- web/index.html + web/explorer.html: coin art/ART (6 decimals), min gas
  0.057art, default LCD https://api.artaquantum.com in both files.
- Headings Arta Quantum, chain-id arta-quantum-1, arta1 prefix untouched.
- CI PR #12 green (18s).

## Watch-only wallet page (2026-12-23, PR #14)

- web/wallet.html: read-only watch-only wallet — full bech32 validation
  (arta prefix + checksum), address in localStorage only, liquid/staked/
  rewards per validator + recent txs via LCD api.artaquantum.com; no keys
  or signing in the browser. Links added from index/explorer; supply card
  wrap fixed. CI PR #14 green.

## Full web wallet (2026-12-23, PR #16)

- wallet.html: full wallet — create/restore 24-word BIP39; private key
  stays in the browser (localStorage) and is never sent anywhere.
- Vendored crypto (no CDN): sha256, ripemd160 (hash.js MIT port,
  oracle-verified), bech32, secp256k1 (RFC6979, low-S), BIP39 wordlist +
  WebCrypto PBKDF2, BIP32 (WebCrypto HMAC-SHA512), cosmos-tx protobuf
  encoder. 10 vendor tests incl. byte-exact SignDoc vs Go reference
  (sender address cross-checked with a Go run of the same key).
- Send/delegate/claim signed SIGN_MODE_DIRECT in-browser, broadcast via
  POST /cosmos/tx/v1beta1/txs, inclusion confirmed (code check).
- Faucet button POSTs {address} to api.artaquantum.com/faucet and shows
  the result/txhash.
- Fix: explorer/wallet tx lookup now uses transfer.sender (message.sender
  does not exist on this chain).
- 68/68 unit tests; CI PR #16 green (16s).

## Broadcast fix (2026-12-23, PR #18)

- wallet.html: POST /cosmos/tx/v1beta1/txs now sends mode "sync" — the
  node rejects a bare {tx_bytes} body ("unsupported return type
  unspecified"). CI PR #18 green.

## Wallet UX + referral (2026-12-23, PR #20)

- wallet.html: simple UX — big Your ART total, Available/Earning/Earned,
  four actions (faucet, one-form delegate, collect earnings, send);
  creation shows 24 words large with paper warning + mandatory
  "I wrote them down"; restore accepts 24 words or base64 key;
  "Show my key" added; referral program (?ref capture, faucet ref field,
  invite link + Copy, /faucet/refs counter); EN/RU toggle.
- Broadcast keeps mode "sync"; crypto/vendor untouched. CI green.

## Broadcast mode enum fix (2026-12-23, PR #22)

- wallet.html: broadcast body uses "BROADCAST_MODE_SYNC" — SDK v0.55
  (protobuf v2) rejects the bare JSON value "sync" for the BroadcastMode
  enum. Single occurrence in the codebase (grep-verified). CI green.

## New landing (2026-12-23, PR #24)

- web/index.html rewritten: warm light theme (cream/graphite/orange+teal,
  Inter, paper texture), mobile-first; sections: hero with live LCD strip,
  why-not-a-token, 3-step get-coins, staking with live APR, last-blocks
  feed, Arta Ecosystem (5 CMC links + banner), quarterly roadmap, footer
  with socials (X, Telegram x2, email, artablockchain.in). Full EN/RU.
- CI PR #24 green (13s). Deploy: Netlify drag-and-drop of web/ as before.

## 2026-12-24 morning (PR #26, #27, #29)

- Stake fee buffer: Max button + hint (leave ~0.05 ART for fees) in the
  staking form — failed txs still burn ~0.0114 ART.
- Cloudflare Web Analytics placeholders before </head> in index.html and
  wallet.html. BLOCKER: beacon token must come from the Cloudflare
  dashboard registered to support@artablockchain.in (owner account) —
  integration is a one-line paste once the token is shared. No fake token.
- Mobile app: waiting for explicit owner approval; stack discussion first.

## Limitations

- Devnet-only adapter; any future network needs a new `NetworkAdapter`
  implementation plus metadata/test vectors.
- `decimals = 6` and the 0.057 uarta/gas default are devnet assumptions from
  the spec, not committed economics.
- No PQ key types; ML-DSA stays research-only in arta-quantum.
- Integration workflow is manual (`workflow_dispatch`) by design.

## Next owner-gated decisions

1. Wallet UX / product direction (out of scope here — headless only).
2. Any real network credentials or hardware-wallet support.
3. Fee/economics parameters for any future testnet.
