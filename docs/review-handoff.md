# External review handoff: payment, retry, operator and ntfy paths

Status: ready for an independent reviewer. No external review has been done yet.

Prepared: 2026-12-31.

Scope: testnet only. Arbitrum Sepolia and Stellar testnet, test USDC only. There are no real funds. Do not test on mainnet.

## 1. Review target and code state

- Repository: `https://github.com/waypoint-works/passport402`
- Branch: `main`
- Pinned commit: `d0b722801fb3f1ea96ec5a328f258537031f9b81` (2026-12-31)
- Backup and restore-script commit: `e02cff4157c8a371b970e08b6fb81ceb3e939be2`
- Last app-code baseline before the docs/scripts commits: `fa35234b58ff975aa8103abdb9e8a0fc1280e5b7` (contracts and app paths; see `docs/audit-scope.md`)
- Hosted demo: `https://passport402.up.railway.app`
- Live web deployment: `b5c6c9a6-4221-4f52-b7de-f8f02d037d91` (`SUCCESS`, created `2026-12-31T09:09:44.649Z`)

The pinned commit includes the scheduled backup scripts and docs added after the app deployment. Commits `e02cff4` and `d0b7228` do not change `apps/web` or `packages/sdk` app code. Later commits add the managed Postgres migration plan and scripts (`docs/postgres-migration.md`, `scripts/migrate-sqlite-to-postgres.ts`, `scripts/pg-backup.ts`, `scripts/pg-restore-check.ts`) and the scheduled Postgres offsite backup path (`.github/workflows/postgres-backup.yml`, `scripts/pg-offsite-backup.ts`, `scripts/run-with-pg-tunnel.mjs`); they do not change app code. On 2027-01-01 the live `web` service was redeployed to managed Postgres without an app-code change. Commit `5230635` adds judge-readiness and failed-workflow alert scripts and workflows; it does not change app code. Record the exact commit you review. If `main` moves, run `git log --oneline d0b7228..main` and state which later diff you include.

This packet covers the payment, retry, operator and ntfy paths. The contract audit scope is separate: see [`docs/audit-scope.md`](audit-scope.md) for the EVM router, multisig and Soroban settlement. Check both if the review includes contract-to-app behavior.

## 2. Scope and files

### Payment path

In scope:

- `packages/sdk/src/seller.ts` (402 challenge, `passport` and `exact` handling, idempotency, paid retry, error responses)
- `packages/sdk/src/x402.ts` (standard x402 `exact` verify/settle, facilitator failover, circuit breaker, fallback auth header, health)
- `packages/sdk/src/challenge.ts`, `packages/sdk/src/exact-client.ts`, `packages/sdk/src/client.ts`, `packages/sdk/src/codec.ts`, `packages/sdk/src/evm.ts`, `packages/sdk/src/stellar.ts`, `packages/sdk/src/types.ts`, `packages/sdk/src/deployment.ts`
- `packages/sdk/src/spend-limits.ts` (buyer-side guards; not contract rules)
- `apps/web/lib/x402.ts`, `apps/web/lib/receipt.ts`, `apps/web/lib/chain.ts`, `apps/web/lib/deployment.ts`, `apps/web/lib/env.ts`, `apps/web/lib/db.ts`
- `apps/web/app/api/premium/asset-report/route.ts`, `apps/web/app/api/premium/account-summary/route.ts`, `apps/web/app/api/premium/latest-ledger/route.ts`
- `apps/web/app/api/passport/receipt/[invoiceId]/route.ts`, `apps/web/app/api/passport/receipt/[invoiceId]/retry/route.ts`
- `apps/web/app/verify/page.tsx`, `apps/web/app/receipt/[invoiceId]/page.tsx`
- `apps/web/app/api/demo/run/route.ts`, `apps/web/lib/demo-agent.ts`, `apps/web/lib/demo-controls.ts`
- Supporting: `deployments/testnet.json`, `docs/security.md`, `ARCHITECTURE.md`

### Retry path

In scope:

- `apps/web/lib/retry-delivery.ts`, `apps/web/lib/retry-executor.ts`, `apps/web/lib/retry-guard.ts`, `apps/web/lib/retry-notes.ts`, `apps/web/lib/background-retry.ts`, `apps/web/lib/stellar-balance.ts`
- `apps/web/instrumentation.ts` (background retry and monitor startup)
- `apps/web/app/api/passport/receipt/[invoiceId]/retry/route.ts`, `apps/web/app/api/operator/retry/[invoiceId]/route.ts`
- `packages/sdk/src/kms.ts` (optional KMS signers; mocked-client tests only)
- `scripts/retry-lz.ts` (manual owner retry; contract-owner path)
- Supporting: `packages/sdk/src/db.ts`, `packages/sdk/src/postgres.ts`, `packages/sdk/src/__tests__/locks.test.ts`, `packages/sdk/src/__tests__/postgres.test.ts`

### Operator path

In scope:

- `apps/web/app/operator/page.tsx`
- `apps/web/lib/operator.ts`, `apps/web/lib/operator-auth.ts`, `apps/web/lib/retry-notes.ts`
- `apps/web/app/api/operator/retry/[invoiceId]/route.ts`, `apps/web/app/api/operator/missed-fill/test/route.ts`
- `apps/web/app/api/health/route.ts`, `apps/web/app/api/dashboard/state/route.ts`
- `apps/web/lib/demo-controls.ts` (origin check helper)
- Supporting: `docs/security.md` operator-token rotation and secret-handling sections, `README.md` operator view and rotation sections

### ntfy, missed-fill monitor and watchdog paths

In scope:

- `apps/web/lib/missed-fill-monitor.ts`
- `apps/web/instrumentation.ts`
- `apps/web/app/api/operator/missed-fill/test/route.ts`
- `apps/web/app/operator/page.tsx`
- `apps/web/app/api/health/route.ts`
- `scripts/health-watchdog.mjs`, `.github/workflows/monitor-watchdog.yml`
- Judge readiness and alert path: `scripts/judge-readiness-alert.mjs`, `scripts/workflow-failure-alert.mjs`, `scripts/lib/ops-alert.mjs`, `.github/workflows/judge-readiness.yml`, `.github/workflows/failed-workflow-alert.yml`
- Related backup path: `scripts/volume-backup.mjs`, `scripts/restore-check.mjs`, `scripts/lib/backup-store.mjs`, `.github/workflows/volume-backup.yml`
- Managed Postgres migration and backup path: `scripts/migrate-sqlite-to-postgres.ts`, `scripts/pg-backup.ts`, `scripts/pg-restore-check.ts`, `scripts/pg-offsite-backup.ts`, `scripts/run-with-pg-tunnel.mjs`, `scripts/lib/app-data.ts`, `.github/workflows/postgres-backup.yml`, `docs/postgres-migration.md`
- Supporting: `README.md` missed-fill monitor, monitor watchdog, backup/restore and rotate-alert-secrets sections; `docs/security.md`; `docs/evidence.md`

Tests for the four paths:

- Payment: `packages/sdk/src/__tests__/seller.test.ts`, `x402.test.ts`, `x402-failover.test.ts`, `challenge.test.ts`, `client.test.ts`, `client-lz-fee.test.ts`, `verify.test.ts`, `spend-limits.test.ts`; `apps/web/__tests__/verify-page.test.ts`, `receipt-path.test.ts`, `x402-health.test.ts`, `latest-ledger.test.ts`, `account-summary.test.ts`, `demo-controls.test.ts`, `demo-run-retry.test.ts`
- Retry: `apps/web/__tests__/retry-delivery.test.ts`, `retry-executor.test.ts`, `retry-guard.test.ts`, `background-retry.test.ts`, `retry-route.test.ts`, `demo-agent-kms.test.ts`, `demo-agent-run-kms.test.ts`; `packages/sdk/src/__tests__/kms.test.ts`, `locks.test.ts`, `postgres.test.ts`
- Operator: `apps/web/__tests__/operator.test.ts`, `retry-route.test.ts`, `missed-fill-monitor.test.ts`, `demo-controls.test.ts`
- ntfy/monitor: `apps/web/__tests__/missed-fill-monitor.test.ts`, `scripts/__tests__/health-watchdog.test.ts`, `scripts/__tests__/ops-alert.test.ts`, `scripts/__tests__/volume-backup.test.ts`, `scripts/__tests__/pg-offsite-backup.test.ts`

Out of scope for this packet: the Solidity contracts, Soroban contract source, LayerZero and Stellar runtimes, the public `x402.org` facilitator service, Railway/ntfy/hosting internals, browser styling and demo media. The contracts are in `docs/audit-scope.md`.

## 3. Exact commands

Run from a fresh clone on Node `>= 22.12`. These commands need no testnet key.

```bash
git clone https://github.com/waypoint-works/passport402.git
cd passport402
git checkout d0b722801fb3f1ea96ec5a328f258537031f9b81
npm ci
```

Focused suites for this packet:

```bash
npx vitest run \
  packages/sdk/src/__tests__/seller.test.ts \
  packages/sdk/src/__tests__/x402.test.ts \
  packages/sdk/src/__tests__/x402-failover.test.ts \
  packages/sdk/src/__tests__/challenge.test.ts \
  packages/sdk/src/__tests__/client.test.ts \
  packages/sdk/src/__tests__/client-lz-fee.test.ts \
  packages/sdk/src/__tests__/verify.test.ts \
  packages/sdk/src/__tests__/spend-limits.test.ts \
  packages/sdk/src/__tests__/kms.test.ts \
  packages/sdk/src/__tests__/locks.test.ts \
  packages/sdk/src/__tests__/postgres.test.ts \
  apps/web/__tests__/retry-delivery.test.ts \
  apps/web/__tests__/retry-executor.test.ts \
  apps/web/__tests__/retry-guard.test.ts \
  apps/web/__tests__/background-retry.test.ts \
  apps/web/__tests__/retry-route.test.ts \
  apps/web/__tests__/demo-run-retry.test.ts \
  apps/web/__tests__/missed-fill-monitor.test.ts \
  apps/web/__tests__/operator.test.ts \
  apps/web/__tests__/verify-page.test.ts \
  apps/web/__tests__/receipt-path.test.ts \
  apps/web/__tests__/x402-health.test.ts \
  apps/web/__tests__/latest-ledger.test.ts \
  apps/web/__tests__/account-summary.test.ts \
  apps/web/__tests__/demo-controls.test.ts \
  apps/web/__tests__/demo-agent-kms.test.ts \
  apps/web/__tests__/demo-agent-run-kms.test.ts \
  scripts/__tests__/health-watchdog.test.ts \
  scripts/__tests__/volume-backup.test.ts \
  scripts/__tests__/pg-migration.test.ts \
  scripts/__tests__/pg-offsite-backup.test.ts
```

Full local checks:

```bash
npm test
npm run typecheck
npm run build
```

Optional Postgres integration test (needs a local PostgreSQL 16 database):

```bash
docker run --rm -d --name passport-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=passport_test -p 5432:5432 postgres:16
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/passport_test npm run test:postgres
```

Local app with no keys (free `402` challenges only):

```bash
npm run demo
```

Live read-only checks (no secrets and no writes):

```bash
curl -sS https://passport402.up.railway.app/api/health
curl -sS https://ntfy-production-08d3e988.up.railway.app/v1/health
curl -sS -o /dev/null -w '%{http_code}\n' https://passport402.up.railway.app/operator
curl -sS -o /dev/null -w '%{http_code}\n' -X POST https://passport402.up.railway.app/api/operator/missed-fill/test
npm run doctor -- --remote https://passport402.up.railway.app
npm run preflight -- --remote https://passport402.up.railway.app
```

Expected read-only results observed on 2026-12-31: `/api/health` HTTP `200` with `ok: true`; ntfy `/v1/health` HTTP `200` with `{"healthy":true,"role":"active"}`; `/operator` HTTP `401` with a Basic challenge; the unauthenticated test-alert POST HTTP `401`. Do not run the paid demo button or `npm run e2e` against production without operator agreement; each makes a real testnet payment.

## 4. Current deployment records (2026-12-31)

| Item | Record |
|---|---|
| Railway project | `1e919df9-8af8-430c-9800-e913f86658c1` (environment `production`, `00d5760a-19f4-4809-96e4-d7066f60f7c2`) |
| Web service | `web` · `2df948ed-13ac-46f7-bff2-3f26725666fa` · `https://passport402.up.railway.app` |
| Current web deployment | `164bd6f2-7fd2-4897-9be1-3740063ec02e` · `SUCCESS` · created `2027-01-01` · uses managed Postgres via `DATABASE_URL` |
| Web volume | `web-volume` · `e8c764f8-f78e-4d13-9ef8-6afdb850bafc` · mounted at `/data`; SQLite `/data/passport.db` |
| ntfy service | `ntfy` · `4454684d-af38-4409-a2d9-1ec0825f3197` · `https://ntfy-production-08d3e988.up.railway.app` |
| Current ntfy deployment | `b7c4148a-5eac-44f0-b64f-d31673d59938` · `SUCCESS` · created `2026-12-31T09:09:00.042Z` · image `binwiederhier/ntfy:v2.41.0` |
| ntfy volume | `ntfy-volume` · `c2757275-e27c-4da6-bb55-603194348240` · mounted at `/data`; `/data/auth.db`, `/data/cache.db` |
| Drill volume | `web-drill-volume` · `45d1347b-92a7-43e0-9b2f-016e50826b1f` · detached, deletion pending (`deletedAt` `2027-01-02`); no service uses it |
| Live web code | latest app-code deployment above; commits `a6de0f7`, `f5fbc85`, `e02cff4`, `d0b7228` add watchdog/backup scripts and docs and do not change `apps/web` or `packages/sdk` |
| Live health snapshot | `2027-01-01T09:45-09:46Z`: `/api/health` `ok: true`, `network: "testnet"`, `errors: []`; monitor enabled, last run `2027-01-01T09:45:51Z` `{ ran: true, scanned: 52, missed: 0, alerted: 0 }`; background retry enabled, last sweep `2027-01-01T09:45:36Z` `{ ran: true, scanned: 52, candidates: 0, attempted: 0, served: 0 }`; retry guard `{ ok: true, reason: null }`. ntfy was not rechecked in this cutover |
| Data as of last backup | Web: 52 invoices, 45 demo runs, 17 IP-hash rows, 28 `kv` rows (snapshot `20270101T093805Z`; Postgres after cutover matched). ntfy unchanged from the `20261231T111032Z` snapshot |
| Router | `0xaa3921fe3a2e5cda3555d7b3bb9081be855a422a` (Arbitrum Sepolia, chain `421614`, EID `40231`) |
| Owner multisig | `0xcbcbbed5d58e5fd10dc4cfccd3a482fc4b9715bc` (2-of-2; owners `0x30d1…` and `0xb8F9…`) |
| Stellar settlement | `CDKD4VAEXPCL5SANXKTHTNBTYNC6VTL4CJTQ5XYXF6YRNCDSTBI5XTC4` (Stellar testnet, EID `40600`, v0.2.0, WASM sha256 `4536a8ec…c48e`) |
| Seller / settlement owner | `GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26` (2 signatures for medium/high actions) |
| Retry executor | `GBRD2R6C5RIMJGM5AFCZOBUFEVD5BBRF2DTMRJ2AZVLCG33G5YDDIU3J` (dedicated key; no owner powers) |
| Demo agent | `0x449FE2D2c2f40223Ca2F9AF1e181b58D7307bD1c` (Arbitrum only) |
| Verification | Router/multisig verified on Sourcify (`exact_match`, matchIds `64523359` / `64523365`); settlement `verified` on StellarExpert; Arbiscan source not submitted (no API key) |
| Monitor watchdog | `.github/workflows/monitor-watchdog.yml`; manual run `52941400271` `success` at `2026-12-31T09:40:15Z` on `a6de0f7`; scheduled 15-minute trigger not yet observed |
| Judge readiness alerts | `.github/workflows/judge-readiness.yml` every 30 minutes and manual dispatch; `.github/workflows/failed-workflow-alert.yml` on `workflow_run` failure/timed_out/startup_failure on `main`; GitHub Actions secrets `ALERT_WEBHOOK_URL` and `ALERT_WEBHOOK_AUTH`; healthy run `53124036119`, test alerts `53124068777` and `53124092588` `success` HTTP 200 on commit `5230635`; scheduled 30-minute trigger not yet observed |
| Offsite backup | `.github/workflows/volume-backup.yml`; manual run `53120393759` `success` on 2027-01-01; snapshot `20270101T093805Z`, `web/passport.db` 143,360 bytes sha256 `c0208340…5b080b2`; a later dispatch while `web` was stopped (run `53120881842`) failed before writing a snapshot because volume SFTP needs a running service; scheduled 03:17 UTC trigger not yet observed |
| Managed Postgres (production web store) | Service `Postgres` · `e0b42ac2-268d-470c-90b3-0d7057d1d29e` · deployment `f6c8bc2c-33c8-4ce1-9aed-2597c835d734` `SUCCESS` · PostgreSQL `18.7` · volume `postgres-volume` `22362af2-9bc5-4540-bf3d-980b6a8f023c` · PITR unavailable on current plan · no public TCP proxy · production `web` cut over 2027-01-01; old SQLite `web-volume` kept for rollback |
| Postgres offsite backup | `.github/workflows/postgres-backup.yml`; daily 03:47 UTC and manual dispatch; Railway SSH tunnel; commits `pg-snapshots/<snapshotId>/backup.json` and `manifest.json`; manual run `53122235211` `success` on `bbcfec2`; snapshot `20270101T095609Z` (commit `f7c996f1396c`, `restoreCheck=ok`); independent restore passed `appReadCheck=ok`; scheduled 03:47 UTC trigger not yet observed |
| Real missed-fill drill | 2026-12-31 on separate `web-drill` service/volume (deleted). Invoice `0xdd8a4d56…`; real monitor alert after 140 s; operator retry served it. Production stayed at 51 served invoices at that time (52 at the 2027-01-01 cutover) |

Full contract addresses and peers: [`deployments/testnet.json`](../deployments/testnet.json). Flow transactions and fees: [`docs/evidence.md`](evidence.md).

## 5. Reviewer access and secret handling

- Public endpoints above need no credentials. Do not expect secrets in this packet, the repo, the docs or evidence.
- The operator view needs HTTP Basic auth: username `operator`, password from the server-only `OPERATOR_TOKEN`. Ask the operator for temporary reviewer access out of band. Do not put the password in an issue, commit, doc or chat.
- The alert channel needs the ntfy admin login and topic URL. Ask the operator out of band. The topic URL, write-only monitor token and admin password stay in Railway service variables and matching GitHub Actions secrets only. Do not print them.
- Never add fake invoices to the production database. Use a local temporary database for tests. The operator test-alert route (`POST /api/operator/missed-fill/test`) is safe because it does not read or write the invoice database, but it does post a real test message to the private alert channel; coordinate before you press it.
- Any live testnet payment needs a separate test key or operator coordination, and testnet funds only. Record the invoice ID, transaction hashes, time and result in `docs/evidence.md` if the operator agrees.
- Report findings without pasting credentials, webhook URLs or session data. Redact tokens in logs and screenshots.

## 6. Open limits and known risks

Confirm or challenge these limits. They are already disclosed in `docs/security.md`, `README.md` and `docs/audit-scope.md`.

- **No review or pilot yet.** No external audit has run. No independent seller or unrelated buyer has completed a pilot. Accensa is an example seller in the same workspace and used project-controlled payers.
- **Testnet only.** No real funds. Do not reuse keys, contracts or settings on mainnet.
- **Operator-run cross-chain path.** The Stellar vault and router ETH float are operator-funded. The Stellar settlement owner is the seller account with two signatures. The EVM router owner is a 2-of-2 multisig with no timelock. Losing both owner keys would lock owner actions.
- **Refund and late settlement.** `PassportRouter.refund` is a manual owner action through the multisig and waits `REFUND_DELAY` (1 day) after `pay`. This reduces, but does not remove, a race with late settlement. A refund returns USDC, not the LayerZero fee. A refunded invoice must not be served or retried.
- **Facilitator trust on `exact`.** The default `exact` path trusts the configured facilitator (`https://x402.org/facilitator`). A second facilitator is opt-in and unset by default; failover and the circuit breaker have mocked tests only. `exact` payments are direct buyer-to-seller Stellar USDC transfers, are not recorded in `PassportSettlement`, have no router refund path, and `/verify` shows the seller database record for them.
- **Retry scope.** Server retries use a dedicated executor key, never pay again on Arbitrum, use shared database leases, and stop on terminal states. The spend guard fails closed when the key is invalid or the balance cannot be read. KMS signers have mocked-client tests only; no live KMS call was made. Manual owner `retry-lz` uses owner keys.
- **Operator access.** One shared `OPERATOR_TOKEN` over HTTP Basic (TLS at the host); no roles, MFA or per-user audit trail. The operator retry and test-alert routes require auth and same-origin. Health and status output show booleans, counts and public addresses only; logs still need care.
- **Alert channel.** The private ntfy service is self-hosted in the same Railway project with default-deny access, a write-only monitor token and admin-only reads. If the web monitor stops, ntfy cannot show that by itself; the GitHub Actions watchdog checks `/api/health` and ntfy `/v1/health`. The Judge readiness workflow (every 30 minutes) alerts on low demo balances, low retry balance/budget, low daily cap, unhealthy state or a disabled demo. The Failed workflow alert workflow posts when CI, Contracts, Monitor watchdog, Volume backup, Postgres backup or Judge readiness fails on `main`. Both use GitHub Actions secrets `ALERT_WEBHOOK_URL` and `ALERT_WEBHOOK_AUTH`; healthy run `53124036119` and labeled test alerts `53124068777` and `53124092588` passed on commit `5230635`. Only manual dispatches were observed for the new workflows; scheduled triggers are unverified. If the web process or ntfy is down, alert posts fail and retry on the next monitor run.
- **Storage and backups.** Production web data moved from the SQLite file on `web-volume` to the managed Railway Postgres `18.7` service on 2027-01-01 and now uses the least-privilege role `passport_app` (DML only, no schema `CREATE`; current deployment `882f13d7-4668-4efe-8495-addb5b86834e`; role deployment `559da60b-d9de-4b19-9c0f-a9ed322f2f89`). Cutover used snapshot `20270101T093805Z` (52 invoices, 45 demo runs, 17 IP-hash rows, 28 `kv` rows); after cutover `/api/health` returned `ok: true` on testnet, an existing receipt and pages returned 200, `/operator` returned 401, and Postgres counts/digests matched the migration with background status keys updating in Postgres. SQLite `web-volume` and `DATA_DIR` are kept for rollback; a live rollback rehearsal on 2027-01-01 served the old challenged receipt from SQLite and left the old volume and archived snapshot byte-identical. PITR is unavailable on the current Railway workspace plan. The scheduled `.github/workflows/postgres-backup.yml` workflow backs up the managed Postgres app tables with `pg:backup` (via `pg:offsite-backup`), stores them under `pg-snapshots/` in the private backup repository and runs `pg:restore-check` in a temporary schema; manual workflow run `53122235211` on `bbcfec2` passed with snapshot `20270101T095609Z` (commit `f7c996f1396c`) and restore check, and an independent restore into a temporary schema passed `appReadCheck=ok`; the scheduled 03:47 UTC run has not been observed yet. See [`docs/postgres-migration.md`](postgres-migration.md). The scheduled SQLite offsite backup keeps 14 snapshots in a private GitHub repository, and the restore check verifies hashes, sizes, `integrity_check`, schema and counts. Only manual workflow dispatch was observed; the daily 03:17 UTC trigger is unverified. The restore check does not overwrite a Railway volume; no live restore with services stopped has been done since automation was added. Pruning removes old snapshots from the branch head, not from Git history.
- **Source verification.** Router and multisig match on Sourcify and the settlement has a StellarExpert validation record. Arbiscan source verification is not submitted because no API key is configured.
- **No mainnet readiness.** Fees, latencies and limits are testnet observations.

## 7. Focus questions

Payment path:

- Does `exact` fail closed on verify and settle errors, and check seller, asset, network, amount and sponsor fields before serving?
- Is `PAYMENT-SIGNATURE` treated as a hint only, with the Stellar contract as the source of truth for `passport`?
- Can an invoice be served twice, served after a refund, or served from a cached body without the matching proof?
- Are receipt `path` values and backfilled `lzGuid`/`stellarTx` values checked against safe sources?
- Are buyer spend limits clearly client-side only?

Retry path:

- Can any retry path make a second Arbitrum payment or serve before settlement?
- Do leases stop two instances from retrying or serving at the same time, in both SQLite and Postgres?
- Does the spend guard fail closed and enforce fee, reserve, daily-spend and daily-attempt limits?
- Do KMS failures fail closed without falling back to a local key?
- Do background sweep limits and terminal states stop retries at the right time?

Operator path:

- Does missing `OPERATOR_TOKEN` return `503` with no data, and wrong credentials return `401`?
- Are all operator routes protected, including retry and test-alert routes, with same-origin POST checks?
- Can any error, health response or status field leak a token, webhook URL, key or database row?
- Is the stored retry-note behavior safe against spoofed sources or stale results?

ntfy path:

- Are `MISSED_FILL_WEBHOOK_URL` and `MISSED_FILL_WEBHOOK_AUTH` server-only and absent from logs, status and responses?
- Does the monitor post at most once per invoice after a 2xx, retry failed posts, cap work per run and use a lease?
- Does the test-alert route avoid invoice database writes and monitor-status changes, and work on testnet only?
- Does the ntfy setup keep anonymous read/write denied, give the monitor write-only access, and keep admin reading behind login?
- Are the watchdog and backup/restore checks sufficient external signals when the monitor or backup stops?

## 8. Report format and coordination

Ask the operator for reviewer access through the repository owner (the `waypoint-works` organization on GitHub). Use an out-of-band channel for credentials.

Report findings by severity (critical, high, medium, low, informational) with file, line, impact, proof of concept (or clear reproduction), and suggested fix. Say clearly which findings affect the live testnet deployment and which affect source only. Include commands run, pass/fail counts, the exact commit reviewed and any later diff included. Record retest notes and remaining risks after fixes.

When the review is complete, record the report reference, date, reviewer and finding status in [`docs/evidence.md`](evidence.md) and update the testnet exit criteria in `README.md`. Credentials shared for review should be rotated after the review.
