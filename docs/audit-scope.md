# External audit scope and checklist

Status: prepared for an independent security review. No external audit has been done yet.

For the narrower app-path handoff (payment, retry, operator and ntfy), with current deployment records and open limits, see [`review-handoff.md`](review-handoff.md). This document covers the wider scope: the EVM router, the EVM multisig, the Soroban settlement and timelock, and the seller code (SDK, web seller routes and helpers).

Audit target: repository `https://github.com/waypoint-works/passport402`, branch `main`, commit `fa35234b58ff975aa8103abdb9e8a0fc1280e5b7` (2026-12-31). This commit includes the current deployment records, matching source, quoted-fee hosted demo and monitor docs. Later docs-only commits add evidence records and do not change code. Record any later diff you want reviewed.

Testnet only. This code is not ready for mainnet and holds no real funds.

## 1. Systems and addresses

Deployed testnet contracts are recorded in `deployments/testnet.json`. These are the addresses to compare with the source:

| Item | Chain | Address / value |
|---|---|---|
| Router (current, 2026-12-30) | Arbitrum Sepolia (chain ID 421614, EID 40231) | `0xaa3921fe3a2e5cda3555d7b3bb9081be855a422a` |
| Owner multisig (current, 2026-12-30) | Arbitrum Sepolia | `0xcbcbbed5d58e5fd10dc4cfccd3a482fc4b9715bc` |
| Multisig owners | Arbitrum Sepolia | `0x30d1e018A914Bd5cc635E4eDE91fc3fD1852F2b7`, `0xb8F93Cdfc568991fA131AE3934FeE0C278eD6cf1` (threshold 2) |
| USDC token | Arbitrum Sepolia | `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d` |
| LayerZero EndpointV2 | Arbitrum Sepolia | `0x6edce65403992e310a62460808c4b910d972f10f` |
| PassportSettlement (v2, WASM hash `4536a8ec76448c652a50e906280e9ef99ddb78519e6d953ca6e218ce3835c48e`) | Stellar testnet (EID 40600) | `CDKD4VAEXPCL5SANXKTHTNBTYNC6VTL4CJTQ5XYXF6YRNCDSTBI5XTC4` |
| USDC SAC | Stellar testnet | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Seller / settlement owner | Stellar testnet | `GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26` |
| LayerZero EndpointV2 | Stellar testnet | `CALTBA5S6GRJEHAXFP45LGGLKWWAF7HTZCPNUBUJF2HWWRRLQNV35AIV` |

The previous v2 router `0x0fd2d7e08c2a76c21549f05f574829fbd801e91a` and multisig `0xdc4cef9771468b1296676148e5709075c67bf9e0` were retired and drained on 2026-12-30 (0 ETH, 0 USDC on the router). The legacy v1 router `0xe2c21c28542aef3709c57f18d4286b492a42b0ad` and v1 settlement `CBYEBMJ7JN42OLTMZR5D2A52WM6X53U7ETTPN5HHD25YEQ6SBVG6UVE4` are also drained history. All four are out of scope.

### Current deployment (2026-12-30)

The current testnet deployment contains the changes that were source-only in the previous commit:

- Router `0xaa3921fe3a2e5cda3555d7b3bb9081be855a422a` has the 1-day `REFUND_DELAY`/`RefundTooEarly` rule and the payable `pay` path (`ZeroFee`, `InsufficientLayerZeroFee(provided, required)`, excess refund, float fallback). The new router owner is multisig `0xcbcbbed5d58e5fd10dc4cfccd3a482fc4b9715bc`; its peer is the unchanged Stellar settlement `CDKD4VAEXPCL5SANXKTHTNBTYNC6VTL4CJTQ5XYXF6YRNCDSTBI5XTC4`.
- Multisig `0xcbcbbed5d58e5fd10dc4cfccd3a482fc4b9715bc` has self-call owner rotation (`addOwner`, `removeOwner`, `setThreshold`). The Safe 2-of-3 and timelock contracts remain local-only and not deployed.
- The hosted web app was redeployed on 2026-12-30 with the receipt `path` field, the `/verify` exact-payment card, the missed-fill monitor, and the SDK `lzFeeWei` option. It was redeployed again on 2026-12-31 (deployment `e3213941-b858-4370-90a4-5bd64961e917`, status `SUCCESS`) with the demo call using `lzFeeWei: "quote"` (buyer-paid fee), the monitor enabled and the updated webhook-delivery docs. A live hosted demo run paid the quoted fee from the demo agent, the router float stayed unchanged, LayerZero delivery completed and the hosted retry route served the receipt (details in `docs/evidence.md`). The same web image was redeployed as deployment `1a2c3302-5b93-4dbe-9395-0de11afef7c6` (`SUCCESS`) on 2026-12-31 to apply the durable private ntfy.sh alert topic. It was redeployed again as deployment `efcffb8e-4090-41ba-86db-a90045b6ce35` (`SUCCESS`) from commit `cf29c4ded30960d5be97ffe257f3cb60ff0142fe` on 2026-12-31 to add the operator-only missed-fill test alert route (`POST /api/operator/missed-fill/test`, testnet only, no invoice database writes). It was redeployed again as deployment `b5c6c9a6-4221-4f52-b7de-f8f02d037d91` (`SUCCESS`) on 2026-12-31 to send an optional webhook auth header (`MISSED_FILL_WEBHOOK_AUTH`) and point the monitor at a private, self-hosted ntfy service in the same Railway project (`ntfy` service `4454684d-af38-4409-a2d9-1ec0825f3197`, image `binwiederhier/ntfy:v2.41.0`, persistent volume at `/data`, 720-hour cache, default-deny auth; deployment `b7c4148a-5eac-44f0-b64f-d31673d59938`, `SUCCESS`). The topic URL, write-only token and admin password are in Railway service variables only. The settlement WASM `4536a8ec76448c652a50e906280e9ef99ddb78519e6d953ca6e218ce3835c48e` was not redeployed.
- The current EVM router and multisig are verified on Sourcify with `exact_match` for creation and runtime bytecode: router matchId `64523359`, verified `2026-12-31T07:48:46Z` ([Sourcify](https://repo.sourcify.dev/421614/0xaa3921fe3a2e5cda3555d7b3bb9081be855a422a)); multisig matchId `64523365`, verified `2026-12-31T07:49:02Z` ([Sourcify](https://repo.sourcify.dev/421614/0xcbcbbed5d58e5fd10dc4cfccd3a482fc4b9715bc)). Arbiscan source verification was not submitted because no Arbiscan/Etherscan API key is configured. The previous v2 EVM contracts remain verified on Sourcify as historical contracts.

Audit the deployed bytecode and matching source. Say clearly in the report which contract address and deployment a finding applies to.

## 2. In scope

### A. EVM router and multisig

- `contracts-evm/src/PassportRouter.sol`
- `contracts-evm/src/PassportOwnerMultisig.sol`
- `contracts-evm/src/interfaces/ILayerZeroEndpointV2.sol` (interface used by the router)
- `contracts-evm/test/PassportRouter.t.sol`
- `contracts-evm/test/PassportOwnerMultisig.t.sol`
- `contracts-evm/test/GovernanceTimelock.t.sol` (local Safe 2-of-3 + OpenZeppelin `TimelockController` flow; not deployed)
- `contracts-evm/test/mocks/` (`MockEndpointV2.sol`, `MockUSDC.sol`, `EvilUSDC.sol`)
- `contracts-evm/foundry.toml`, `contracts-evm/remappings.txt`
- `packages/sdk/src/codec.ts` and `packages/sdk/src/codec.golden.json` (message format shared with Solidity and Rust)
- `scripts/deploy-evm.ts`, `scripts/deploy-multisig.ts`, `scripts/deploy-safe-2of3.ts`, `scripts/deploy-timelock.ts`, `scripts/safe-2of3-exec.ts`, `scripts/refund.ts`, `scripts/set-peers.ts`, `scripts/lib/evm-governance.ts`

Out of scope in this folder: `contracts-evm/src/HelloSender.sol` (LayerZero spike contract, not part of Passport 402), generated `lib/` and `out/`.

### B. Soroban settlement and timelock

- `contracts-stellar/passport-settlement/Cargo.toml`
- `contracts-stellar/passport-settlement/src/lib.rs`
- `contracts-stellar/passport-settlement/src/codec.rs`
- `contracts-stellar/passport-settlement/src/types.rs`
- `contracts-stellar/passport-settlement/src/errors.rs`
- `contracts-stellar/passport-settlement/src/test.rs`
- `contracts-stellar/passport-timelock/Cargo.toml`
- `contracts-stellar/passport-timelock/src/lib.rs`
- `contracts-stellar/passport-timelock/src/test.rs`
- `contracts-stellar/Cargo.toml`, `contracts-stellar/Cargo.lock`, `contracts-stellar/rust-toolchain.toml`, `contracts-stellar/Makefile`
- `scripts/deploy-stellar.ts`, `scripts/stellar-multisig.ts`, `scripts/retry-lz.ts`

Out of scope: `contracts-stellar/hello-spike/`, vendored LayerZero crates under `contracts-stellar/dependencies/`, and the legacy v1 WASM.

### C. Seller and payment code (SDK and web)

SDK:

- `packages/sdk/src/seller.ts` (402 challenge, `passport` and `exact` handling, idempotency, paid retry, error responses)
- `packages/sdk/src/x402.ts` (standard x402 `exact` verify/settle, facilitator failover, circuit breaker, fallback auth header, health status)
- `packages/sdk/src/challenge.ts`, `packages/sdk/src/codec.ts`, `packages/sdk/src/exact-client.ts`
- `packages/sdk/src/stellar.ts`, `packages/sdk/src/evm.ts`, `packages/sdk/src/client.ts`
- `packages/sdk/src/kms.ts` (optional AWS KMS EVM and Ed25519 signers)
- `packages/sdk/src/db.ts`, `packages/sdk/src/postgres.ts` (store, keys, leases)
- `packages/sdk/src/spend-limits.ts` (buyer-side spend limits; client guards, not contract rules)
- `packages/sdk/src/types.ts`, `packages/sdk/src/deployment.ts`
- Tests: `packages/sdk/src/__tests__/*.test.ts` (including `postgres.integration.test.ts`)

Web seller and helpers:

- `apps/web/lib/receipt.ts`, `apps/web/lib/x402.ts`, `apps/web/lib/db.ts`
- `apps/web/lib/retry-delivery.ts`, `apps/web/lib/retry-executor.ts`, `apps/web/lib/retry-guard.ts`, `apps/web/lib/retry-notes.ts`, `apps/web/lib/background-retry.ts`, `apps/web/lib/missed-fill-monitor.ts`
- `apps/web/lib/demo-agent.ts`, `apps/web/lib/demo-controls.ts`, `apps/web/lib/operator.ts`, `apps/web/lib/operator-auth.ts`, `apps/web/lib/chain.ts`, `apps/web/lib/env.ts`
- `apps/web/app/api/premium/asset-report/route.ts`, `apps/web/app/api/premium/account-summary/route.ts`, `apps/web/app/api/premium/latest-ledger/route.ts`
- `apps/web/app/api/passport/receipt/[invoiceId]/route.ts`, `apps/web/app/api/passport/receipt/[invoiceId]/retry/route.ts`
- `apps/web/app/api/operator/retry/[invoiceId]/route.ts`, `apps/web/app/api/operator/missed-fill/test/route.ts`, `apps/web/app/api/demo/run/route.ts`, `apps/web/app/api/health/route.ts`, `apps/web/app/api/dashboard/state/route.ts`
- `apps/web/app/verify/page.tsx`, `apps/web/app/receipt/[invoiceId]/page.tsx`
- `apps/web/instrumentation.ts`
- Tests: `apps/web/__tests__/*.test.ts`
- `scripts/example-seller.ts` (standalone seller example), `scripts/retry-lz.ts`, `scripts/x402-client.ts`

Also in scope as supporting material:

- `docs/security.md` (trust model and known limits)
- `ARCHITECTURE.md`
- `docs/seller-guide.md`
- `deployments/testnet.json`

Out of scope: LayerZero contracts and crates, Stellar Core/Soroban runtime, USDC token contracts, the public `x402.org` facilitator service, AWS KMS service, PostgreSQL server, OpenZeppelin and Safe library code, Railway hosting configuration, browser UI styling, and demo media.

## 3. Trust model and assets to review

- Assets: test USDC on Arbitrum Sepolia and Stellar testnet; the router ETH float; the Stellar settlement vault; owner keys on both chains; the retry executor key or KMS key; the operator token; the optional missed-fill webhook URL, write-only auth token and ntfy admin credentials.
- Cross-chain `passport` path: buyer pays USDC and a LayerZero fee on Arbitrum; the router marks the invoice used and sends one LayerZero message; the Stellar settlement contract records the payment and serves later. The router ETH float and Stellar vault are operator-funded.
- Standard x402 `exact` path: the buyer pays the seller directly on Stellar through a facilitator (`x402.org` by default). The seller trusts the facilitator verify and settle response. This path does not use `PassportSettlement`.
- Governance: the current router owner is a 2-of-2 `PassportOwnerMultisig` with self-call owner rotation and no timelock. A separate Safe 2-of-3 and OpenZeppelin timelock flow exists in scripts and tests only and is not deployed. The Stellar settlement owner is a Stellar account with 2 signatures for medium/high actions.
- Signers: optional AWS KMS signers for the EVM demo agent and Stellar retry executor take precedence over local keys and fail closed. KMS is covered by mocked-client tests only.
- Server: Node.js app with SQLite by default or Postgres when `DATABASE_URL` is set.

## 4. Review questions by area

### Router (`PassportRouter.sol`)

- Can `pay` be replayed for the same invoice across chains or after a refund? Check `used`, `payments`, `paidAt` and the Stellar single-use record.
- Check the packed message encoding and decoding against `codec.golden.json`. Check seller length, field offsets, version byte, payer bytes and amount bounds.
- Check USDC transfer ordering, fee-on-transfer or unusual token behavior (see `EvilUSDC.sol`), reentrancy and return values.
- Check ETH float accounting: can `pay` spend more than the quoted fee, drain float, or leave the contract unable to pay LayerZero? Check `receive`, `fundGas`, `withdrawGas`, `withdrawUSDC`.
- Check access control on `setPeer`, `setOptions`, `pause`, `unpause`, `withdrawGas`, `withdrawUSDC`, `transferOwnership`, `refund`.
- Check the `REFUND_DELAY` rule and `RefundTooEarly`. Can a refund still race a late LayerZero settlement? What happens if a refunded invoice later settles on Stellar?
- Check the buyer-paid fee path: `ZeroFee` on a zero quote, `InsufficientLayerZeroFee` for any positive `msg.value` below the quote, refund of excess ETH, reentrancy, and the zero-value float fallback. Confirm `msg.value` cannot exceed the quoted fee or leave the router short.
- Check zero-address, zero-ID, zero-amount, bad EID, bad options and paused-state guards.

### Multisig (`PassportOwnerMultisig.sol`)

- Check 2-of-2 confirmation rules: double confirm, replay, execute before threshold, execute twice, confirmation by proposer, unknown IDs.
- Check arbitrary target calls (including calls back into the multisig or router), return data handling, failed calls leaving `executed` false, and ETH receive.
- Check owner rotation: `addOwner`, `removeOwner` and `setThreshold` are `onlySelf`; direct calls revert `NotSelf`; rotation requires the normal propose/confirm/execute path; `removeOwner` cannot drop owners below threshold and keeps the owner array consistent; duplicate/zero owners are rejected. Check events and confirm there is no timelock.
- Review the local-only Safe 2-of-3 and timelock scripts/tests for future governance, but treat them as not deployed.

### Soroban settlement (`passport-settlement`)

- Check every state-changing function for `require_auth` and owner checks: `fund`, `withdraw`, `set_paused`, `set_max_invoice_amount`, settlement entry points.
- Check the LayerZero endpoint/OApp call path: peer validation, source EID/chain, sender bytes, message replay, one message per invoice, payload parsing and codec bounds.
- Check invoice ID validation, seller and amount matching, USDC SAC transfer, vault accounting, event emission and return values.
- Check pause, max invoice amount and constructor guards. Check no zero or duplicated records.
- Check `PassportTimelock`: admin-only schedule/execute/cancel, delay rules, target/function/args matching, replay, and owner-gated execution from the timelock.
- Compare the built WASM hash with `4536a8ec76448c652a50e906280e9ef99ddb78519e6d953ca6e218ce3835c48e` if the build reproduces it.

### Seller and SDK

- `seller.ts` and `x402.ts`: exact verify/settle fail-closed behavior, amount/seller/asset/network matching, idempotent paid retry, invoice pruning, rate limits, error status codes, facilitator failover and circuit breaker, fallback auth header isolation and redaction.
- `receipt.ts`: path classification (`passport`, `exact`, `unknown`), backfill of `lzGuid` and `stellarTx`, trust of external Scan API responses, and the verifier reading the app receipt record for exact payments.
- `db.ts` and `postgres.ts`: SQL parameterization, schema/quoted identifiers, lease atomicity, token-safe release, expiry and concurrent acquirers. Check that SQLite and Postgres behavior matches.
- Retry path (`retry-delivery.ts`, `retry-executor.ts`, `retry-guard.ts`, `background-retry.ts`): no second Arbitrum payment, fee caps, reserve, daily limits, key handling, stop conditions, idempotency and shared leases.
- KMS signers (`kms.ts`): key spec/algorithm checks, public key to address mapping, DER signature parsing, failure behavior and no fallback when KMS is set.
- Server routes: `withPassport` use on all paid endpoints, operator basic auth and same-origin checks, demo lock and quotas, health data not leaking secrets.
- Missed-fill monitor: webhook URL secrecy, one post per invoice, retry on failure, lease behavior, payload contents and no secret or payload leakage.
- Buyer guards (`spend-limits.ts`, `spend-limits` tests): client-only claim is stated; check limit checks happen before signing or paying.

## 5. Test commands

Run from a fresh checkout of the audit commit. These commands match `.github/workflows/ci.yml` and `.github/workflows/contracts.yml`.

Requirements: Node.js 22.12+, Foundry (solc 0.8.24), Rust toolchain 1.101.0 with the `wasm32v1-none` target and `rustfmt`, and PostgreSQL 16 for the optional integration test.

### EVM

```bash
cd contracts-evm
forge fmt --check
forge test
```

Useful focused commands:

```bash
forge test --match-contract PassportRouterTest -vvv
forge test --match-contract PassportOwnerMultisigTest -vvv
forge test --match-contract GovernanceTimelockTest -vvv
```

### Stellar

```bash
cd contracts-stellar
npm ci
npx build-utils-rust resolve --cwd . --cargo-dir .
cargo fmt -p passport-settlement --check
cargo test -p passport-settlement
cargo test -p passport-timelock
cargo build --target wasm32v1-none --release -p passport-settlement
sha256sum target/wasm32v1-none/release/passport_settlement.wasm
```

The timelock owner-gated settlement test is in `passport-settlement/src/test.rs`, so `cargo test -p passport-settlement` runs it too.

### Node, SDK and web

```bash
npm ci
npm test
npm run typecheck
npm run build
```

The default `npm test` skips the real Postgres integration test unless `TEST_DATABASE_URL` is set. To run it against a test database:

```bash
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/passport_test npm run test:postgres
```

Focused suites for seller and x402 review:

```bash
npx vitest run packages/sdk/src/__tests__/seller.test.ts \
  packages/sdk/src/__tests__/x402.test.ts \
  packages/sdk/src/__tests__/x402-failover.test.ts \
  packages/sdk/src/__tests__/kms.test.ts \
  packages/sdk/src/__tests__/verify.test.ts \
  packages/sdk/src/__tests__/locks.test.ts \
  packages/sdk/src/__tests__/postgres.test.ts \
  packages/sdk/src/__tests__/evm.test.ts \
  packages/sdk/src/__tests__/client-lz-fee.test.ts \
  apps/web/__tests__/retry-delivery.test.ts \
  apps/web/__tests__/retry-guard.test.ts \
  apps/web/__tests__/background-retry.test.ts \
  apps/web/__tests__/missed-fill-monitor.test.ts \
  apps/web/__tests__/verify-page.test.ts \
  apps/web/__tests__/receipt-path.test.ts \
  scripts/__tests__/health-watchdog.test.ts \
  scripts/__tests__/volume-backup.test.ts \
  scripts/__tests__/pg-migration.test.ts \
  scripts/__tests__/pg-offsite-backup.test.ts
```

All tests use local mocks or local databases. No testnet key is needed. Live testnet transactions from earlier runs are listed in `docs/evidence.md` and are evidence, not a test suite.

## 6. Known limits to confirm, not rediscover

These are already disclosed in `docs/security.md` and `README.md`:

- The cross-chain path uses an operator-funded Stellar vault and Arbitrum ETH float. This is custodial and adds operator risk.
- The default `exact` path trusts one `x402.org` facilitator. A second facilitator can be configured but is unset by default; failover is mocked-tested only.
- Refunds are manual owner actions. The current router has a 1-day refund delay, which reduces the race with late settlement but does not remove it.
- The current multisig supports self-call owner rotation but has no timelock. The Safe 2-of-3 and timelock are local-only.
- The current router accepts a buyer or relayer-paid LayerZero fee, and the hosted demo now sends the quoted fee from the demo agent. The Stellar vault and router ETH float are still operator-funded and remain operator-dependent.
- `/verify` shows exact payments from the seller database, not from `PassportSettlement`. Exact payments still have no router refund path.
- No independent sellers, buyers or external audit exist yet.
- KMS signers and facilitator failover have mocked tests only; no live KMS call has been made here. Postgres mode was tested against the managed Railway Postgres on 2026-12-31 (see below). The missed-fill monitor has mocked tests and live webhook delivery tests (a local seeded stale invoice posted real alerts on 2026-12-31); the hosted monitor is enabled and sends to a private, self-hosted ntfy service on Railway with default-deny access control, a write-only access token, admin-only reading and a 720-hour (30-day) message cache on a persistent volume. Anonymous read and write to the topic return HTTP 403. The URL, token and admin password stay in Railway variables and matching GitHub Actions secrets only (the secrets are used by the judge-readiness and failed-workflow alert workflows). A real missed-fill drill on 2026-12-31 triggered a hosted alert from a separate test deployment and volume (not the production database): invoice `0xdd8a4d56...`, real Arbitrum payment, monitor alert after 140 s, operator retry settled and served the invoice with a Stellar tx; the drill service and volume were deleted. `.github/workflows/monitor-watchdog.yml` and `scripts/health-watchdog.mjs` add a scheduled external check of `/api/health` and ntfy health. `.github/workflows/judge-readiness.yml`, `scripts/judge-readiness-alert.mjs`, `.github/workflows/failed-workflow-alert.yml`, `scripts/workflow-failure-alert.mjs` and `scripts/lib/ops-alert.mjs` add low-balance/daily-cap alerts every 30 minutes and alerts on failed watched workflows; healthy run `53124036119` and test alerts `53124068777` and `53124092588` passed on 2027-01-01. Backup/restore of the web, drill and ntfy volumes was tested on temporary copies with SQLite `integrity_check` and hash checks. `.github/workflows/volume-backup.yml`, `scripts/volume-backup.mjs` and `scripts/restore-check.mjs` add a scheduled offsite backup of the web and ntfy SQLite files to a private GitHub repository and a restore verification check on the newest snapshot (hash, size, `integrity_check`, schema, counts and 36-hour freshness); seed tests are in `scripts/__tests__/volume-backup.test.ts`. The hosted `web` service moved from SQLite on one volume to managed Postgres on 2027-01-01 and uses the least-privilege role `passport_app` (DML only, no schema `CREATE`); a live rollback rehearsal on 2027-01-01 left the old SQLite volume and archived snapshot intact. The old SQLite volume is kept for rollback (single-host risk, no point-in-time recovery, and no live overwrite restore has been done since the scheduled backup was added). On 2026-12-31 the managed Railway Postgres 18.7 service (`Postgres`) was tested on testnet with the production snapshot `20261231T111032Z`: schema-isolated integration tests (7 passed), SQLite-to-Postgres migration with matching counts and canonical SHA-256 hashes, non-empty target guard and `--replace` rerun, logical backup (`scripts/pg-backup.ts`) and restore into a temporary schema (`scripts/pg-restore-check.ts`, counts/hashes/app-read check passed, schema dropped), plus restart persistence check. Production `web` cut over to managed Postgres on 2027-01-01 (deployment `164bd6f2-7fd2-4897-9be1-3740063ec02e`); health, counts and digests were verified after cutover. Least-privilege role review remains open. Railway PITR is unavailable on the current workspace plan. `.github/workflows/postgres-backup.yml` adds a scheduled offsite backup of the managed Postgres app tables via `scripts/pg-offsite-backup.ts` (which runs `pg:backup`), `scripts/run-with-pg-tunnel.mjs` and `pg:restore-check`; manual run `53122235211` succeeded with snapshot `20270101T095609Z` and restore check, while the scheduled run has not been observed yet. Details: [`docs/postgres-migration.md`](postgres-migration.md).

## 7. Reviewer checklist

Engagement:

- [ ] Record the audited commit (the pinned commit in the header above), dates, reviewer names and report version.
- [ ] Confirm the scope above and list anything added or removed.
- [ ] Separate findings for source code and for deployed bytecode.

Contracts:

- [ ] Router: replay, refund timeout, message codec, token handling, ETH float, owner powers.
- [ ] Multisig: 2-of-2 logic, replay, arbitrary calls, failed execute, ownership transfer path.
- [ ] Settlement: auth checks, endpoint/peer validation, codec bounds, single-use payment, vault accounting, pause and max amount.
- [ ] Timelock: admin-only schedule/execute/cancel, delay, target and calldata binding, replay.
- [ ] Compare live EVM bytecode and Stellar WASM hash with the build from the audit commit.

Seller and SDK:

- [ ] `passport` and `exact` verify/settle flows fail closed and match seller, asset, network and amount.
- [ ] Receipt/verifier path logic and backfill trust boundaries.
- [ ] SQLite/Postgres stores, SQL parameterization and lock leases.
- [ ] Retry executor spend guard, no second payment, shared leases and stop rules.
- [ ] KMS fail-closed behavior and key handling.
- [ ] Web routes: auth, same-origin, rate limits, secret redaction in health and status.
- [ ] Missed-fill webhook URL secrecy and alert behavior.

Verification:

- [ ] Run all commands in section 5 and record pass/fail counts.
- [ ] Confirm the scheduled volume backup and restore check pass and the backup destination repository is private.
- [ ] Confirm the Postgres integration test runs with `TEST_DATABASE_URL` and the default suite skips it cleanly.
- [ ] Review the SQLite-to-Postgres migration, logical backup, offsite backup and restore-check scripts (`scripts/migrate-sqlite-to-postgres.ts`, `scripts/pg-backup.ts`, `scripts/pg-offsite-backup.ts`, `scripts/run-with-pg-tunnel.mjs`, `scripts/pg-restore-check.ts`, `scripts/lib/app-data.ts`, `.github/workflows/postgres-backup.yml`).
- [ ] Review existing tests for gaps and report missing cases with the finding.

Report:

- [ ] Findings by severity (critical, high, medium, low, informational) with file, line, impact, proof of concept and fix.
- [ ] State clearly which findings affect the live testnet deployment and which affect source only.
- [ ] Retest notes and remaining risks after fixes.
