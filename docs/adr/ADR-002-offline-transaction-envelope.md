# ADR-002: Offline transaction envelope and phase separation

- **Status:** accepted (2026-12-22)
- **Author:** Arta Blockchain
- **Scope:** arta-wallet offline transaction lifecycle

## Decision

The transaction lifecycle is split into four independent phases with
file-based, versioned envelopes between them:

| Phase     | Input             | Output                        | Network use                       |
| --------- | ----------------- | ----------------------------- | --------------------------------- |
| quote     | transfer intent   | unsigned envelope (JSON)      | account state, simulation, height |
| sign      | unsigned envelope | signed envelope (JSON)        | height + chain ID check only      |
| broadcast | signed envelope   | tx hash                       | chain ID check, submission        |
| confirm   | tx hash           | inclusion proof (`code == 0`) | polling                           |

Envelope schema (version 1, strict — unknown fields rejected):
`schemaVersion, requestId, chainId, rpcUrl, fromAddress, toAddress,
amountBase, denom, memo, accountNumber, sequence, gasLimit, feeBase,
gasPriceBase, timeoutHeight, createdAt`.

Signed envelope: `schemaVersion, request` (the full unsigned envelope),
`requestSha256` (SHA-256 over canonicalized request JSON), `txBytesBase64`,
`createdAt`. No mnemonic, private key or other secret ever appears.

## Rationale

- **Separation of duties.** Quoting (economic decision), signing
  (cryptographic act) and broadcasting (public action) have different trust
  and review requirements; files make each phase independently inspectable
  and replayable.
- **Tamper evidence.** `requestSha256` binds the signed bytes to the exact
  quoted request; any edit to chain ID, denom, addresses, amount, fee or
  sequence changes the hash and is rejected before broadcast.
- **Bounded validity.** `timeoutHeight` (quote height + 100 blocks) replaces
  indefinite signatures; expired envelopes are refused before signing and
  broadcasting.
- **Nonce discipline.** An in-process `NonceTracker` refuses to sign the same
  `account+sequence` twice without explicit confirmation, and the offline
  path contains no automatic sequence retry (the online helper keeps its
  explicit confirmation callback as the single sanctioned retry).
- **Artifact hygiene.** Atomic writes with mode 0600 and no-overwrite
  semantics prevent clobbering signed artifacts.

## Alternatives considered

- **Single-shot `transfer` only:** keeps the M5 helper, but couples economic
  review with signing; rejected for the offline flow (the helper remains for
  scripting).
- **Amino/Protobuf binary envelopes:** smaller but not human-inspectable;
  JSON with strict validation was preferred for reviewability.
- **No expiry:** indefinitely valid signatures are unacceptable for a wallet
  handling future value; `timeoutHeight` is mandatory.

## Consequences

- Envelope files are working artifacts (`*.quote.json`, `*.signed.json`) and
  are gitignored; example reports in `integration-reports/` contain no keys.
- New envelope schema versions require a new `schemaVersion`, a migration
  note here, and new validation tests.
