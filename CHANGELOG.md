# Changelog

All notable changes to Passport 402 are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). This project uses
testnet-only releases. Older transaction-level history is in
[`docs/evidence.md`](docs/evidence.md).

## [Unreleased]

### Added

- Short **Stellar relevance** section at the top of the README. It leads with
  the standard x402 Stellar `exact` scheme and the verified `PassportSettlement`
  contract.
- `docs/api.md` with the HTTP API overview. `docs/openapi.yaml` has the full
  schema.
- `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md` and
  `.project-prep-review.md`.
- Dependabot configuration for npm, Cargo and GitHub Actions.
- Dependabot alerts and private vulnerability reporting enabled on GitHub.

### Changed

- The repository moved to the `waypoint-works` GitHub org. README links now
  point to the new owner. Historical on-chain metadata still records the
  original `abrcrmb/passport402` source repo.
- README "How it works" now shows the current router `0xaa39…` instead of the
  drained previous router.
- `.gitignore` now also ignores `build/` and `*.wasm` output.

### Fixed

- Hardened the retry spend budget, snapshot audit, demo request body limit and
  client timeouts.
- Stellar CLI scripts pass keys through environment variables instead of
  command arguments. EVM `cast` scripts use a temporary encrypted keystore.
