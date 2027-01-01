# Web database: move from SQLite volume to managed Postgres

Status: cut over to managed Postgres on testnet on 2027-01-01; hosted app uses least-privilege role `passport_app`; health and data verified; SQLite rollback rehearsed; scheduled offsite Postgres backup workflow added; controlled overwrite restore drill passed from verified snapshot `20270101T105800Z`.

Scope: testnet only. The app runs on Arbitrum Sepolia and Stellar testnet with test USDC. No real funds, keys or mainnet settings are involved. The live `web` service now uses managed Postgres through `DATABASE_URL` as the least-privilege role `passport_app`. The old SQLite `web-volume` stays mounted with `DATA_DIR` set for rollback. See section 3b for the cutover record and section 3c for the role change and rollback rehearsal.

## 1. Current state

| Item | Record |
|---|---|
| Production web store | Managed Postgres (`DATABASE_URL` set on `web` as least-privilege role `passport_app`, private `postgres.railway.internal:5432/railway`). The `postgres` owner role is used only for admin scripts, migrations and backups over a temporary tunnel. `DATA_DIR` and SQLite `web-volume` (`e8c764f8-f78e-4d13-9ef8-6afdb850bafc`, `/data`) are kept for rollback (rehearsed 2027-01-01). |
| Production web deployment | `web` · `2df948ed-13ac-46f7-bff2-3f26725666fa` · deployment `882f13d7-4668-4efe-8495-addb5b86834e` (`SUCCESS`, 2027-01-01; restored to Postgres with `passport_app` after the rollback rehearsal in section 3c) |
| Managed Postgres service | `Postgres` · `e0b42ac2-268d-470c-90b3-0d7057d1d29e` in project `passport402-demo`, environment `production` |
| Postgres deployment | `f6c8bc2c-33c8-4ce1-9aed-2597c835d734` (`SUCCESS`, created `2026-12-31T11:43:58.185Z`); initial deployment was `57212904-e5f3-4e36-9cb3-443112eddfc6` |
| Postgres version | PostgreSQL `18.7` (`postgres-ssl:18` image from the Railway `postgres-pitr` template) |
| Postgres volume | `postgres-volume` · `22362af2-9bc5-4540-bf3d-980b6a8f023c` · mount `/var/lib/postgresql/data` |
| Public network | No public TCP proxy (the temporary test proxy was deleted; `tcp-proxy list` shows none). The app uses the private Railway network; tests used a temporary SSH tunnel, whose temporary SSH key was removed. |
| Point-in-time recovery | Unavailable on the current workspace plan. `railway postgres pitr status` showed `enabled: false`, `bucketWired: false`; `pitr enable` failed with `Point-in-time recovery is only available for Pro workspaces`. No WAL bucket is attached. |
| Data in Postgres now | After the controlled overwrite restore drill on 2027-01-01: 55 invoices (52 served, 3 challenged), 47 demo runs, 18 IP-hash rows, 28 `kv` rows restored from snapshot `20270101T105800Z`. `invoices`, `demo_runs` and `demo_ip_runs` digests matched the snapshot after the drill; `kv` `bg_retry_status` refreshed when the background timer ran. |
| Live health check at `2027-01-01T10:47Z` | `GET /api/health` HTTP `200`, `ok: true`, `network: "testnet"`, `errors: []`, monitor enabled (`lastRun 10:47:01Z`, `scanned: 55`), background retry enabled (`lastSweep 10:46:46Z`, `scanned: 55`); web env DB user `passport_app`; `pg_stat_activity` showed the app's idle `passport_app` session |

The new database password appeared once in local tool output during tunnel setup. It was rotated immediately: the `postgres` role password was changed with SQL, and the Railway variables `DATABASE_URL`, `PGPASSWORD` and `POSTGRES_PASSWORD` were updated with `skipDeploys: true`. A redeploy confirmed the rotated credentials work and the data survived. No secret is in the repo, docs or evidence.

## 2. Scripts

All scripts use `DATABASE_URL` from the environment and never print the URL. They require Node `>= 22.12` and the repo dependencies (`npm ci`).

- `npm run migrate:sqlite-to-postgres -- --source <passport.db> [--schema <name>] [--replace]` (`scripts/migrate-sqlite-to-postgres.ts`)
  - Copies `invoices`, `demo_runs`, `demo_ip_runs` and `kv` in one transaction. Skips `db_locks`.
  - Keeps `demo_runs` IDs and resets the `demo_runs_id_seq` sequence to `MAX(id)`.
  - Refuses a non-empty target unless `--replace` is passed. `--replace` truncates in the same transaction, so a failure rolls back.
  - Checks counts and canonical row SHA-256 per table, then opens the app store (`openPostgresInvoiceDb`) to confirm reads.
  - `--schema` creates and uses a separate schema; without it, the connection's `search_path` (normally `public`) is used.
- `npm run pg:setup-app-role` (`scripts/setup-postgres-app-role.ts`)
  - Idempotent setup for the least-privilege `passport_app` role. Requires the owner connection in `DATABASE_URL` and the app password in `PASSPORT_APP_PASSWORD`; neither value is printed.
  - Creates or updates the role with `LOGIN`, no elevated attributes and `search_path=public`; resets schema, database, table and sequence grants to the documented DML-only set.
  - Checks catalog privileges and connects as `passport_app` to confirm that both `CREATE TABLE` in `public` and `CREATE SCHEMA` fail with SQLSTATE `42501`.
  - Requires the five app tables, both indexes and `demo_runs_id_seq` to exist first.
- `npm run pg:backup -- --out <backup.json>` (`scripts/pg-backup.ts`)
  - Logical backup of the four app tables in JSON with row counts and canonical SHA-256 digests. Does not copy `db_locks`.
  - Includes app rows (including served payloads), so treat the file as sensitive; the script writes it with mode `600`. Keep it out of git and public storage.
  - Manifest fields: `schemaVersion: 1`, `createdAt`, `testnetOnly: true`, `source: "postgres"`, `tables`, `dbLocksMigrated: false`. Row hashes normalize SQLite numbers and Postgres `BIGINT` strings, and sort rows so collation order does not matter.
- `npm run pg:restore-check -- --backup <backup.json> [--keep]` (`scripts/pg-restore-check.ts`)
  - Validates the backup and its `testnetOnly: true` flag and hashes.
  - Creates a fresh temporary schema `restore_check_<timestamp>_<hex>`, restores all four tables, resets the `demo_runs` sequence, verifies counts and SHA-256 digests, then checks app reads with `openPostgresInvoiceDb`.
  - Drops the temporary schema at the end (also after a failed restore) unless `--keep` is passed. Existing app schemas are not changed.
- `npm run pg:overwrite-restore -- --backup <backup.json> --replace` (`scripts/pg-overwrite-restore.ts`)
  - Controlled overwrite of the public app tables (`invoices`, `demo_runs`, `demo_ip_runs`, `kv`) and `db_locks`; requires `--replace`.
  - Validates the backup, restores it into a temporary schema, checks counts, canonical SHA-256 digests and app reads, and drops the temporary schema before touching `public`.
  - In one transaction, locks and truncates the public app tables, inserts rows in batches, resets `demo_runs_id_seq`, and verifies counts/digests before COMMIT; then checks app reads against `public`.
  - Any preflight, insert or verification failure rolls back the public transaction.
- `npm run pg:offsite-backup -- [--restore-check] [--snapshot-id YYYYMMDDTHHMMSSZ]` (`scripts/pg-offsite-backup.ts`)
  - Runs `npm run pg:backup`, validates the backup and its `testnetOnly: true` flag, builds a manifest with byte size, SHA-256 and table counts/digests, and commits `backup.json` and `manifest.json` under `pg-snapshots/<snapshotId>/` in the private backup repository.
  - Keeps the newest `BACKUP_KEEP` snapshots (default 14) under the `pg-snapshots/` prefix only; volume snapshots under `snapshots/` are not touched. The backup repository must be private.
  - With `--restore-check` (or `PG_RESTORE_CHECK=1`), runs `npm run pg:restore-check` on the backup before it removes the temporary file.
  - `scripts/run-with-pg-tunnel.mjs` starts `railway connect Postgres --tunnel-only --ssh`, keeps the local connection URL in a mode-600 temporary file, runs a command with `DATABASE_URL` set, then stops the tunnel and deletes the file. It never prints the URL or password.
  - `.github/workflows/postgres-backup.yml` runs daily at 03:47 UTC and on manual dispatch (testnet only). It uses the existing `RAILWAY_API_TOKEN`, `RAILWAY_SSH_PRIVATE_KEY` and `BACKUP_REPO_TOKEN` GitHub secrets, so the database stays on the private Railway network with no public TCP proxy.
- Shared helpers and tests: `scripts/lib/app-data.ts`, `scripts/lib/app-role.ts`, `scripts/__tests__/pg-migration.test.ts` (5 tests), `scripts/__tests__/pg-offsite-backup.test.ts` (4 tests), `scripts/__tests__/app-role.test.ts` (5 tests).

## 3. Tests done on 2026-12-31 and 2027-01-01 (testnet only)

1. Source snapshot: read the newest offsite backup snapshot `20261231T111032Z` (backup commit `fd0ba95feaa8`) to `/tmp`; `web/passport.db` was 143,360 bytes, SHA-256 `8b568c2ef564b55517542c87f4777a838292090f6bebad1f1d1b75aa6b0b3e83`, SQLite `integrity_check` `ok`, counts 51 invoices, 45 demo runs, 17 `demo_ip_runs`, 28 `kv`, 0 `db_locks`.
2. Migration into isolated schema `migration_test_1798716996`: passed count, digest and app-read checks.
3. Migration into default `public`, then guard and rerun:
   - First run passed with the same counts and digests.
   - A second run without `--replace` failed with `Target Postgres schema already has app data. Pass --replace to replace it.` and left data unchanged.
   - Rerun with `--replace` passed.
4. Postgres integration tests: `TEST_DATABASE_URL=<managed Postgres over temporary SSH tunnel> npm run test:postgres` passed 7 of 7 tests (schema isolation, invoices, demo runs/kv, leases, concurrent acquirer).
5. Logical backup: `npm run pg:backup -- --out /tmp/pg-migration/backup-public.json` produced a mode-`600` file of 99,606 bytes with `testnetOnly: true`, `source: "postgres"` and `dbLocksMigrated: false`. Measured time over the tunnel: about 1.6 s.
6. Restore check: `npm run pg:restore-check -- --backup /tmp/pg-migration/backup-public.json` restored to a temporary schema, matched all counts and hashes, passed the app-read check, dropped the schema, and left no `restore_check_%` schemas. Measured time over the tunnel: about 27 s (sequential inserts; the migration also took about 27 s over the tunnel).
7. Restart check: redeployed the `Postgres` service to `f6c8bc2c-33c8-4ce1-9aed-2597c835d734` (`SUCCESS`) with the updated variables; after restart the counts were 51/45/17/28 and a fresh backup matched every digest.
8. Unit tests: `npx vitest run scripts/__tests__/pg-migration.test.ts` passed 5 of 5 tests.

Canonical digests verified before and after restart:

| Table | Rows | SHA-256 |
|---|---:|---|
| `invoices` | 51 | `678de36084475869548002e9408e14f0f617a29b534144fbf2c54e6f04e142dd` |
| `demo_runs` | 45 | `0a83d1a2a3994dda747a5e489eaacbebdeb525980ec278982111a8242f7d2bc1` |
| `demo_ip_runs` | 17 | `cf6a5a5493811b40b72d6680db6246e2101526bb69621ebb5dfaadf7ba3fd767` |
| `kv` | 28 | `2c6c52764c5f62c55a080e6627b39eed008f71922fa8a10830d0fac11190d490` |

Production stayed on SQLite: `web` had no `DATABASE_URL`, `/api/health` was `ok` on testnet, and no `web` deployment or variable changed. Test artifacts in `/tmp` (SQLite copy, backup JSON with row data, connection env files) were deleted after the checks.

On 2027-01-01 the scheduled offsite backup path was tested on testnet: unit tests passed (`scripts/__tests__/pg-offsite-backup.test.ts` 4, `pg-migration` 5, `volume-backup` 6); a local live run over a temporary Railway SSH tunnel ran `pg:offsite-backup` (which invokes `pg:backup`) and `pg:restore-check`, wrote a mode-600 99,606-byte backup with 51/45/17/28 rows and `testnetOnly: true`, committed snapshot `20270101T093407Z` (commit `ef5ff7a3ac99`) under `pg-snapshots/` in the private backup repository, and passed the restore check in a temporary schema that was dropped. Temporary SSH key and files were removed. Manual run `53122235211` on `main` commit `bbcfec2` succeeded on 2027-01-01 with snapshot `20270101T095609Z` (commit `f7c996f1396c`, `restoreCheck=ok`, 52/45/17/28); the scheduled 03:47 UTC run was not observed yet.

## 3b. Cutover record (2027-01-01, testnet only)

1. **Fresh backup.** Manual dispatch of `.github/workflows/volume-backup.yml` (run `53120393759`) succeeded with restore check. Snapshot `20270101T093805Z`: `web/passport.db` 143,360 bytes, SHA-256 `c02083403602a128d7658e95ac0aa8c1e64802f31f350bc515d47d3575b080b2`; SQLite `integrity_check` `ok`; counts 52 invoices, 45 demo runs, 17 `demo_ip_runs`, 28 `kv`, 0 `db_locks`. The local copy matched the manifest hash and size.
2. **Freeze writes.** Railway `deploymentStop` stopped web deployment `b5c6c9a6-4221-4f52-b7de-f8f02d037d91`; service status showed `stopped: true` and hosted `/api/health` timed out. `ntfy` and `Postgres` stayed running. A second backup dispatch while `web` was stopped (run `53120881842`) failed before writing a snapshot because Railway volume SFTP needs a running service (`Failed to initialize SFTP session`); the verified pre-stop snapshot `20270101T093805Z` was used, as allowed by step 2 of the procedure. Writes between the snapshot and the freeze were only scheduled status updates, which refreshed in Postgres after start.
3. **Migrate.** Through a temporary Railway SSH tunnel to `Postgres`, `migrate:sqlite-to-postgres --source <fresh-passport.db> --replace` passed: target replaced in one transaction, counts 52/45/17/28, digests verified, `demo_runs` sequence reset and `appReadCheck: ok`. Digests after migration: `invoices` `4a67ec7f2e63...`, `demo_runs` `0a83d1a2a399...`, `demo_ip_runs` `cf6a5a549381...`, `kv` `f6435626e42a...`.
4. **Switch the app.** The private Postgres `DATABASE_URL` was set on `web` with `skipDeploys: true`; the value was never printed. `DATA_DIR` and `web-volume` stayed unchanged. `railway redeploy --service web` created deployment `164bd6f2-7fd2-4897-9be1-3740063ec02e` (`SUCCESS`, stopped false).
5. **Verify after cutover.**
   - `/api/health`: HTTP `200`, `ok: true`, `network: "testnet"`, `errors: []`, missed-fill monitor enabled (last run `2027-01-01T09:45:51.000Z`, scanned 52), background retry enabled (last sweep `2027-01-01T09:45:36.000Z`, scanned 52), retry guard `ok`.
   - `/dashboard`, `/verify`, an existing served receipt (`0x2f61c51e…`) and its receipt page returned HTTP `200`; `/operator` returned HTTP `401` without credentials. Receipt status stayed `served` with matching Arbitrum, LayerZero and Stellar links.
   - A fresh `pg:backup` over a temporary tunnel showed 52 invoices, 45 demo runs, 17 `demo_ip_runs`, 28 `kv`. `invoices` (`4a67ec7f2e63...`), `demo_runs` (`0a83d1a2a399...`) and `demo_ip_runs` (`cf6a5a549381...`) matched the migration digests; `kv` changed to `e1351cd3270e...` because `bg_retry_status` (`09:46:21Z`) and `missed_fill_status` (`09:45:51Z`) were updated by the running app.
   - Web deployment logs had 13 lines and no error, database, secret or URL matches. Temporary SSH keys, tunnel files, local SQLite copy and local backup JSON were removed.
6. **Prove the scheduled backup path after cutover.** Manual dispatch of `.github/workflows/postgres-backup.yml` (run `53122235211`, commit `bbcfec2`) succeeded. It committed snapshot `20270101T095609Z` (backup commit `f7c996f1396c`; `backup.json` 100,179 bytes, sha256 `d32f2ad83476...`, `testnetOnly: true`, `source: postgres`, counts 52/45/17/28) under `pg-snapshots/`, and its `--restore-check` passed. A separate restore of `backup.json` over a temporary SSH tunnel created schema `restore_check_1798797454987_cc66c9`, restored all four tables with matching counts and digests, passed the app read check (`appReadCheck=ok`), and dropped the schema. Workflow logs had no connection URL or password. The scheduled 03:47 UTC trigger has not been observed yet.
7. **Prove a fresh hosted payment writes to Postgres.** On 2027-01-01 at 10:01 UTC, `POST /api/demo/run` with `resource: latest-ledger` returned HTTP 200 in 31.53 s for invoice `0x40bf92…3d08a` (`served`, Arb tx `0x1ded95…eb9c`, Stellar tx `a6a97ae…362d`). Public receipt HTTP 200 matched. A direct `pg:backup` read at `10:01:34Z` found the new invoice row with receipt fields and served payload, `demo_runs` 47, `demo_ip_runs` 18 and `kv` `demo_last_run_at` updated; one old challenged invoice was pruned, leaving 52 served invoices. Sanitized proof: [`docs/postgres-cutover-payment-proof.json`](postgres-cutover-payment-proof.json).

## 3c. Least-privilege role and rollback rehearsal (2027-01-01, testnet only)

1. **App role.** Created `passport_app` over a temporary Railway SSH tunnel with a generated password (never printed, logged or committed). Attributes: login only; `rolsuper`, `rolcreatedb`, `rolcreaterole`, `rolreplication` and `rolbypassrls` are all false; `search_path=public`. Grants: `USAGE` on schema `public` with no `CREATE`; `CONNECT` on database `railway` with no `CREATE`; `SELECT, INSERT, UPDATE, DELETE` on `public.invoices`, `public.demo_runs`, `public.demo_ip_runs`, `public.kv` and `public.db_locks`; `USAGE, SELECT` on `public.demo_runs_id_seq` with no sequence `UPDATE`. Role checks showed schema/DB create denied, DDL (`CREATE TABLE`) rejected with `42501`, and a DML insert/update/delete rollback test in a transaction succeeded; app-role read counts were 55 invoices, 47 demo runs, 18 `demo_ip_runs`, 28 `kv`, 0 `db_locks`.
2. **Schema-existence gate.** `PostgresInvoiceDatabase.ready()` (`packages/sdk/src/postgres.ts`) now checks `to_regclass` for all five app tables and both indexes before running `POSTGRES_SCHEMA`; when all exist it skips the DDL, so the app role needs only DML and sequence usage. Missing objects still run schema creation, which requires owner rights. Added unit test `"skips schema creation when all tables and indexes already exist"` in `packages/sdk/src/__tests__/postgres.test.ts`; the Postgres unit file passed 7 tests, and `npm run typecheck` and `npm run build` passed.
3. **Switch hosted app.** Set `web` `DATABASE_URL` to the `passport_app` URL with `skipDeploys: true` (value never printed; the owner variables on the `Postgres` service were unchanged for admin and backup scripts). Deployed `web` deployment `559da60b-d9de-4b19-9c0f-a9ed322f2f89` (`SUCCESS`, stopped false). At `2027-01-01T10:41Z`: `/api/health` HTTP 200 `ok: true`, `network: "testnet"`, `errors: []`; background sweep at `10:41:33Z` scanned 55 with 0 attempted/served; missed-fill last run `10:40:21Z`; receipt `/api/passport/receipt/0x40bf928…d08a` HTTP 200 `status: served` with matching tx/GUID; `/dashboard` 200; `/operator` 401 without auth. `pg_stat_activity` showed a `passport_app` idle connection (and no owner sessions from the app).
4. **Pre-rehearsal baseline.** Archived snapshot `snapshots/20270101T093805Z/web/passport.db` in private repo `abrcrmb/passport402-backups` was 143,360 bytes, SHA-256 `c02083403602a128d7658e95ac0aa8c1e64802f31f350bc515d47d3575b080b2`, git blob `3024e621b5eeae45365ceb5c9dea0d27a940631d`. Live `web-volume /passport.db` downloaded before rollback was 143,360 bytes, SHA-256 `b30f793f563bb7d0a4f302a4e45930f81200d8e40e49fdc18a7cf691d37e5b03`, `integrity_check` ok, counts 52 invoices, 45 demo runs, 17 `demo_ip_runs`, 28 `kv`, 0 `db_locks` (51 served + 1 challenged). Pre-rehearsal `pg:backup` had 55/47/18/28 rows with `invoices` `255751354abc…`, `demo_runs` `50f3b9dcc0c9…`, `demo_ip_runs` `8a2126a812c6…`.
5. **Rehearse SQLite rollback.** Temporarily set `web` variables with `skipDeploys: true`: `BACKGROUND_RETRY=0`, `MISSED_FILL_WEBHOOK_URL` to a single space (the monitor trims and disables it), and `DATABASE_URL` to a single space (the store trims and falls back to SQLite). Redeployed `web` to deployment `7e7dc69b-8d81-4076-acd6-ad13de4ab154` (`SUCCESS`). Hosted checks: `/api/health` HTTP 200 `ok: true`, `network: "testnet"`, background retry disabled, missed-fill disabled; `/api/passport/receipt/0x074484cc…343d43` returned HTTP 200 `status: challenged` (this old pre-cutover invoice is absent in Postgres, HTTP 404 there, proving the SQLite `web-volume` was serving); `/dashboard` 200 and `/api/dashboard/state` 200 (`dailyRuns: 0`). The post-cutover invoice `0x40bf928…d08a` returned HTTP 404 on SQLite as expected because it was created after cutover. No writes were made during rollback: both timers were disabled and only read-only GETs were issued.
6. **Restore Postgres.** Restored `DATABASE_URL` to the `passport_app` URL, restored the original `MISSED_FILL_WEBHOOK_URL` (value not printed) and set `BACKGROUND_RETRY=1` (it was unset before; default behavior is unchanged). Redeployed deployment `882f13d7-4668-4efe-8495-addb5b86834e` (`SUCCESS`, stopped false). `/api/health` HTTP 200 `ok: true`, `network: "testnet"`, `errors: []`, background retry enabled (`lastSweep`: `2027-01-01T10:46:46Z`, scanned 55, 0 attempted/served) and missed-fill enabled (`lastRun`: `10:47:01Z`, scanned 55, 0 missed/alerted). `0x074484cc…343d43` returned 404 and `0x40bf928…d08a` returned 200 `status: served` again. `web` env DB user was `passport_app`; `pg_stat_activity` showed the app's idle `passport_app` session.
7. **Old snapshot and data intact.** Archived `20270101T093805Z/web/passport.db` still matched manifest SHA-256 `c020…` and git blob `3024…`. Live `web-volume /passport.db` after the rehearsal was byte-identical to before: 143,360 bytes, SHA-256 `b30f793f563bb7d0a4f302a4e45930f81200d8e40e49fdc18a7cf691d37e5b03`, `integrity_check` ok, same counts 52/45/17/28/0, old challenged and old served rows intact. Postgres `invoices`/`demo_runs`/`demo_ip_runs` counts and digests were identical before and after rollback; only `kv` changed (`bg_retry_status` and `missed_fill_status` refreshed by the restored timers).
8. **Post-role backup check.** Manual dispatch of `.github/workflows/postgres-backup.yml` (run `53128705827`, remote `main` commit `5230635`, `success` at `2027-01-01T10:58:22Z`) committed snapshot `20270101T105800Z` (backup commit `d63daf1bb716`; 103,159 bytes, SHA-256 `a062c62b5020…`, counts 55/47/18/28) and passed `restoreCheck=ok`. The workflow used the `postgres` owner credentials over a temporary SSH tunnel; the app role was unchanged.

## 3d. Controlled overwrite restore drill (2027-01-01, testnet only)

1. **Backup first.** Downloaded the latest snapshot `20270101T105800Z` from `abrcrmb/passport402-backups` to a mode-700 directory (files mode 600). Manifest and file checks passed: `testnetOnly: true`, `source: postgres`, `dbLocksMigrated: false`, 103,159 bytes, SHA-256 `a062c62b5020eb57814bf005861a33d067559bb8117a2f5173c30ad137d0ff34`, 55 invoices, 47 demo runs, 18 `demo_ip_runs`, 28 `kv` rows. `validatePgBackup` and `validatePgOffsiteManifest` passed.
2. **Verify before production.** Over a temporary Railway SSH tunnel, `pg:restore-check` restored the snapshot into temporary schema `restore_check_1798802765546_42a458`, matched all counts and digests, passed `appReadCheck=ok`, and dropped the schema. A pre-drill backup of current production was taken at `2027-01-01T11:26:33.799Z` (103,159 bytes, SHA-256 `57b21145…`, counts 55/47/18/28) and also passed `pg:restore-check` in dropped schema `restore_check_1798802794036_40d57b`. The pre-drill backup matched the snapshot for `invoices`, `demo_runs` and `demo_ip_runs`; only `kv` had newer status keys.
3. **Run the overwrite.** `npm run pg:overwrite-restore -- --backup <snapshot>/backup.json --replace` printed `PRECHECK OK schema=overwrite_preflight_1798802837536_7c6f2e dropped=true appReadCheck=ok` and `OK schema=public sequence=public.demo_runs_id_seq appReadCheck=ok` with 55 `255751354abc`, 47 `50f3b9dcc0c9`, 18 `8a2126a812c6`, 28 `be6f862876e3`. The public overwrite ran in one transaction; the app kept serving and hosted `/api/health` stayed HTTP 200 `ok: true`, `network: "testnet"`, `errors: []`; `/dashboard` returned 200 and `/operator` returned 401 without auth.
4. **Verify after overwrite.** A fresh `pg:backup` at `2027-01-01T11:28:05.031Z` (103,159 bytes, SHA-256 `9f4bd09b…`) matched snapshot counts and digests for `invoices`, `demo_runs` and `demo_ip_runs`; `kv` digest became `f3edddbb1ab8…` because the running background timer updated `bg_retry_status`. `demo_runs_id_seq` had `last_value=47`, `is_called=true`, matching `MAX(id)=47`. No `restore_check_%` or `overwrite_preflight_%` schemas remained. Temporary SSH key `passport402-overwrite-drill`, the SSH agent, and local backup/manifest files were removed.

## 4. Cutover procedure (used on 2027-01-01; keep for rollback and repeat)

### Preconditions

- Owner approval to move the hosted web database. This is a testnet-only service; do not reuse the database, keys or settings on mainnet.
- Take a fresh offsite SQLite snapshot with `.github/workflows/volume-backup.yml` (manual dispatch) or `npm run backup:volumes`, and run `npm run restore:check`. Record the snapshot ID, manifest hashes and counts.
- Confirm managed Postgres is healthy (`Postgres` deployment `SUCCESS`, `postgres-volume` ready) and has free disk. Confirm no PITR dependency: current workspace plan has no PITR, so recovery relies on logical backups.
- Confirm the scheduled Postgres backup destination and credentials before cutover: private repository `abrcrmb/passport402-backups` (or another private repository) with the existing `BACKUP_REPO_TOKEN`, plus `RAILWAY_API_TOKEN` and `RAILWAY_SSH_PRIVATE_KEY` for the Railway SSH tunnel. `PG_BACKUP_SERVICE` defaults to `Postgres`. No public database URL or TCP proxy is needed.

### Cutover steps

1. **Freeze writes.** Stop the `web` service (or otherwise remove all writers; retries, monitor and seller API also write, so a read-only flag is not enough). Keep `ntfy` running. Tell users the hosted demo is briefly down.
2. **Take the final snapshot.** While `web` is stopped, download `/passport.db` or use the latest verified offsite snapshot from step 1. Verify its SHA-256 and `PRAGMA integrity_check` locally before copy. Railway volume SFTP needs a running service; if the download fails while stopped, use the verified pre-stop snapshot and record that. On 2027-01-01 the pre-stop snapshot `20270101T093805Z` was used after the stopped-service download failed.
3. **Migrate.** Point `DATABASE_URL` at the managed Postgres owner URL (private Railway network, or a temporary SSH tunnel with a temporary key). Run:
   `npm run migrate:sqlite-to-postgres -- --source <final-passport.db> --replace`
   The script runs in one transaction, verifies counts and hashes, resets the `demo_runs` sequence and checks app reads. Stop on any error; `web` stays stopped.
4. **Switch the app.** Run `npm run pg:setup-app-role` with the owner connection to create or refresh the least-privilege `passport_app` role, then set `DATABASE_URL` on the `web` service to the `passport_app` URL for the managed Postgres (do not give `web` the `postgres` owner URL; never print the value). Leave `DATA_DIR` and `web-volume` in place for rollback. Restart/redeploy `web` once; `apps/web/lib/db.ts` caches the store choice per process.
5. **Verify.**
   - `GET https://passport402.up.railway.app/api/health` returns `ok: true`, `network: "testnet"`, `errors: []`, monitor and background retry enabled.
   - Read `/dashboard`, one existing receipt and `/operator`; compare counts with the migration summary (52 invoices, 45 demo runs, 17 IP-hash rows, 28 `kv` rows at the cutover snapshot; 51 at the 2026-12-31 test snapshot).
   - Run one testnet-only synthetic check (for example a testnet payment to a test endpoint or a retry action) only if needed; no real funds. Do not add a fake invoice to production just to test.
   - Check Railway logs for database errors; make sure no secret or URL is logged.
6. **Confirm scheduled Postgres backup and restore check.** The workflow `.github/workflows/postgres-backup.yml` runs `node scripts/run-with-pg-tunnel.mjs -- npm run pg:offsite-backup -- --restore-check` daily at 03:47 UTC and on manual dispatch. It opens a temporary Railway SSH tunnel, runs the existing `pg:backup` script, commits the JSON and manifest to the private repository under `pg-snapshots/`, keeps the newest 14 snapshots, and runs `pg:restore-check` against a temporary schema that it drops. The backup contains app rows, so the repository must stay private and the workflow must not print the URL or rows. Run it by manual dispatch after cutover and confirm the new snapshot and restore check pass. Keep the existing SQLite volume workflow active until cutover is confirmed, then decide whether to keep it for rollback only or retire it.
7. **Rollback (rehearsed on 2027-01-01, see section 3c).**
   - To keep `web-volume` byte-identical, first set `BACKGROUND_RETRY=0` and set `MISSED_FILL_WEBHOOK_URL` to a single space (or remove it); then set `DATABASE_URL` to blank/whitespace (or remove it) and redeploy `web` so it opens `/data/passport.db` on `web-volume`. Confirm `/api/health` and a pre-cutover receipt; a post-cutover invoice will be missing from SQLite. If the SQLite file changed or was damaged, restore the final pre-cutover snapshot using the tested volume restore steps in `README.md`.
   - To restore Postgres, put the `passport_app` `DATABASE_URL` and original monitor variables back (set `BACKGROUND_RETRY=1` or remove it) and redeploy; confirm `/api/health`, timers and a current Postgres-only invoice.
   - Any writes made to Postgres after cutover are not in SQLite. On testnet, repeat the migration from the latest Postgres backup or accept test-data loss; do not run both stores at once.

### Security and testnet-only controls

- Keep `DATABASE_URL` and other database credentials only in Railway service variables and GitHub secrets. Never print, log, commit or paste them. Generated local tunnel files must be mode `600` and deleted after use.
- Use the private Railway network for the app. Do not leave a public TCP proxy enabled. If a temporary tunnel is needed, register a temporary SSH key, use an SSH agent and remove the key after the work.
- The hosted app uses the least-privilege Postgres role `passport_app`: login only, no superuser/createdb/createrole/replication/bypassrls, `search_path=public`, `USAGE` (no `CREATE`) on schema `public` and database `railway`, DML on the five app tables and `USAGE, SELECT` on `demo_runs_id_seq`. The app role cannot run schema DDL; `PostgresInvoiceDatabase.ready()` skips the DDL once all five tables and two indexes exist. Schema changes and backups/migrations use the `postgres` owner credentials from the `Postgres` service over a temporary tunnel. Re-check grants when adding tables or columns.
- Backups contain app rows including served payloads and retry notes. Store them only in a private repository or encrypted storage, keep local backups mode `600`, and delete temporary copies after tests.
- No mainnet settings, real funds or production keys are added. PITR is unavailable on the current Railway workspace plan; do not claim continuous recovery until a Pro plan or another PITR-capable database is in place.

## 5. Remaining open items

- Cutover is done (2027-01-01) and the SQLite `web-volume` rollback was rehearsed live the same day with the old snapshot unchanged (section 3c). Post-cutover writes are still not in SQLite; rolling back loses them unless they are re-migrated or accepted.
- The scheduled Postgres offsite backup workflow is added; manual run `53122235211` passed with snapshot `20270101T095609Z` and restore check, plus an independent temporary-schema restore with app read check. After the role change and rollback rehearsal, manual run `53128705827` passed with snapshot `20270101T105800Z` and restore check (section 3c); its scheduled 03:47 UTC run has not been observed yet. PITR is unavailable on the current plan.
- Controlled live overwrite restore into the production Postgres `public` schema passed on 2027-01-01 from snapshot `20270101T105800Z` (section 3d). The new `pg:overwrite-restore` script is the repeatable path; it verifies the backup in a temporary schema first and requires `--replace`.
- Logical backup does not include `db_locks` (leases are ephemeral). The migration does not alter existing tables or add schema migrations; the store's `POSTGRES_SCHEMA` creates missing tables and indexes only.
- The migration inserts rows one at a time; this took about 27 s for 142 rows over an SSH tunnel. Batch inserts can be added if data grows, but the 142-row set is small.
- ntfy keeps its own SQLite files and is covered by the existing volume backup workflow, not by the Postgres scripts.
