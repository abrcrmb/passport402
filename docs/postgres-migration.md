# Web database: move from SQLite volume to managed Postgres

Status: planned and tested on testnet; production cutover not done.

Scope: testnet only. The app runs on Arbitrum Sepolia and Stellar testnet with test USDC. No real funds, keys or mainnet settings are involved. The live `web` service still uses SQLite on `web-volume`. Setting `DATABASE_URL` on `web` is the cutover step and needs explicit approval.

## 1. Current state

| Item | Record |
|---|---|
| Production web store | SQLite on `web-volume` (`e8c764f8-f78e-4d13-9ef8-6afdb850bafc`, mounted at `/data`). `web` has `DATA_DIR` set and no `DATABASE_URL`. |
| Production web deployment | `web` · `2df948ed-13ac-46f7-bff2-3f26725666fa` · deployment `b5c6c9a6-4221-4f52-b7de-f8f02d037d91` (`SUCCESS`), unchanged by this work |
| Managed Postgres service | `Postgres` · `e0b42ac2-268d-470c-90b3-0d7057d1d29e` in project `passport402-demo`, environment `production` |
| Postgres deployment | `f6c8bc2c-33c8-4ce1-9aed-2597c835d734` (`SUCCESS`, created `2026-12-31T11:43:58.185Z`); initial deployment was `57212904-e5f3-4e36-9cb3-443112eddfc6` |
| Postgres version | PostgreSQL `18.7` (`postgres-ssl:18` image from the Railway `postgres-pitr` template) |
| Postgres volume | `postgres-volume` · `22362af2-9bc5-4540-bf3d-980b6a8f023c` · mount `/var/lib/postgresql/data` |
| Public network | No public TCP proxy (the temporary test proxy was deleted; `tcp-proxy list` shows none). The app uses the private Railway network; tests used a temporary SSH tunnel, whose temporary SSH key was removed. |
| Point-in-time recovery | Unavailable on the current workspace plan. `railway postgres pitr status` showed `enabled: false`, `bucketWired: false`; `pitr enable` failed with `Point-in-time recovery is only available for Pro workspaces`. No WAL bucket is attached. |
| Data in Postgres now | Test copy of the `20261231T111032Z` production snapshot (51 invoices, 45 demo runs, 17 IP-hash rows, 28 `kv` rows). `db_locks` was empty and is not copied. |
| Live health check at `2026-12-31T11:44:54Z` | `GET /api/health` HTTP `200`, `ok: true`, `network: "testnet"`, `errors: []`, monitor enabled, background retry enabled |

The new database password appeared once in local tool output during tunnel setup. It was rotated immediately: the `postgres` role password was changed with SQL, and the Railway variables `DATABASE_URL`, `PGPASSWORD` and `POSTGRES_PASSWORD` were updated with `skipDeploys: true`. A redeploy confirmed the rotated credentials work and the data survived. No secret is in the repo, docs or evidence.

## 2. Scripts

All scripts use `DATABASE_URL` from the environment and never print the URL. They require Node `>= 22.12` and the repo dependencies (`npm ci`).

- `npm run migrate:sqlite-to-postgres -- --source <passport.db> [--schema <name>] [--replace]` (`scripts/migrate-sqlite-to-postgres.ts`)
  - Copies `invoices`, `demo_runs`, `demo_ip_runs` and `kv` in one transaction. Skips `db_locks`.
  - Keeps `demo_runs` IDs and resets the `demo_runs_id_seq` sequence to `MAX(id)`.
  - Refuses a non-empty target unless `--replace` is passed. `--replace` truncates in the same transaction, so a failure rolls back.
  - Checks counts and canonical row SHA-256 per table, then opens the app store (`openPostgresInvoiceDb`) to confirm reads.
  - `--schema` creates and uses a separate schema; without it, the connection's `search_path` (normally `public`) is used.
- `npm run pg:backup -- --out <backup.json>` (`scripts/pg-backup.ts`)
  - Logical backup of the four app tables in JSON with row counts and canonical SHA-256 digests. Does not copy `db_locks`.
  - Includes app rows (including served payloads), so treat the file as sensitive; the script writes it with mode `600`. Keep it out of git and public storage.
  - Manifest fields: `schemaVersion: 1`, `createdAt`, `testnetOnly: true`, `source: "postgres"`, `tables`, `dbLocksMigrated: false`. Row hashes normalize SQLite numbers and Postgres `BIGINT` strings, and sort rows so collation order does not matter.
- `npm run pg:restore-check -- --backup <backup.json> [--keep]` (`scripts/pg-restore-check.ts`)
  - Validates the backup and its `testnetOnly: true` flag and hashes.
  - Creates a fresh temporary schema `restore_check_<timestamp>_<hex>`, restores all four tables, resets the `demo_runs` sequence, verifies counts and SHA-256 digests, then checks app reads with `openPostgresInvoiceDb`.
  - Drops the temporary schema at the end (also after a failed restore) unless `--keep` is passed. Existing app schemas are not changed.
- Shared helpers and tests: `scripts/lib/app-data.ts`, `scripts/__tests__/pg-migration.test.ts` (5 tests).

## 3. Tests done on 2026-12-31 (testnet only)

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

## 4. Cutover plan (when approved)

### Preconditions

- Owner approval to move the hosted web database. This is a testnet-only service; do not reuse the database, keys or settings on mainnet.
- Take a fresh offsite SQLite snapshot with `.github/workflows/volume-backup.yml` (manual dispatch) or `npm run backup:volumes`, and run `npm run restore:check`. Record the snapshot ID, manifest hashes and counts.
- Confirm managed Postgres is healthy (`Postgres` deployment `SUCCESS`, `postgres-volume` ready) and has free disk. Confirm no PITR dependency: current workspace plan has no PITR, so recovery relies on logical backups.
- Decide the scheduled Postgres backup destination before cutover. Use the existing private repository `abrcrmb/passport402-backups` (or another private repository) and a GitHub Actions secret `WEB_DATABASE_URL` for a scheduled job. Do not commit the URL.

### Cutover steps

1. **Freeze writes.** Stop the `web` service (or otherwise remove all writers; retries, monitor and seller API also write, so a read-only flag is not enough). Keep `ntfy` running. Tell users the hosted demo is briefly down.
2. **Take the final snapshot.** While `web` is stopped, download `/passport.db` or use the latest verified offsite snapshot from step 1. Verify its SHA-256 and `PRAGMA integrity_check` locally before copy.
3. **Migrate.** Point `DATABASE_URL` at the managed Postgres (private Railway network, or a temporary SSH tunnel with a temporary key). Run:
   `npm run migrate:sqlite-to-postgres -- --source <final-passport.db> --replace`
   The script runs in one transaction, verifies counts and hashes, resets the `demo_runs` sequence and checks app reads. Stop on any error; `web` stays stopped.
4. **Switch the app.** Set `DATABASE_URL` on the `web` service to the managed Postgres URL (copy through the Railway UI or use a Railway variable reference; never print it). Leave `DATA_DIR` and `web-volume` in place for rollback. Restart/redeploy `web` once; `apps/web/lib/db.ts` caches the store choice per process.
5. **Verify.**
   - `GET https://passport402.up.railway.app/api/health` returns `ok: true`, `network: "testnet"`, `errors: []`, monitor and background retry enabled.
   - Read `/dashboard`, one existing receipt and `/operator`; compare counts with the migration summary (51 invoices, 45 demo runs, 17 IP-hash rows, 28 `kv` rows at this snapshot).
   - Run one testnet-only synthetic check (for example a testnet payment to a test endpoint or a retry action) only if needed; no real funds. Do not add a fake invoice to production just to test.
   - Check Railway logs for database errors; make sure no secret or URL is logged.
6. **Enable scheduled Postgres backup and restore check.** Add a scheduled workflow (for example `postgres-backup.yml`) that runs `npm run pg:backup -- --out <file>` with `DATABASE_URL` from the GitHub secret `WEB_DATABASE_URL`, commits the JSON to the private backup repository, keeps the newest 14 snapshots, and runs `npm run pg:restore-check -- --backup <file>` against the managed Postgres (temporary schema) or a separate scratch database. The backup contains app rows, so the repository must stay private and the workflow must not print the URL or rows. Keep the existing SQLite volume workflow active until cutover is confirmed, then decide whether to keep it for rollback only or retire it.
7. **Rollback.**
   - Stop `web`, remove or blank `DATABASE_URL`, and restart `web` so it opens the existing `/data/passport.db` on `web-volume` again. If the SQLite file changed or was damaged, restore the final pre-cutover snapshot using the tested volume restore steps in `README.md`.
   - Any writes made to Postgres after cutover are not in SQLite. On testnet, repeat the migration from the latest Postgres backup or accept test-data loss; do not run both stores at once.

### Security and testnet-only controls

- Keep `DATABASE_URL` and other database credentials only in Railway service variables and GitHub secrets. Never print, log, commit or paste them. Generated local tunnel files must be mode `600` and deleted after use.
- Use the private Railway network for the app. Do not leave a public TCP proxy enabled. If a temporary tunnel is needed, register a temporary SSH key, use an SSH agent and remove the key after the work.
- The current database user is the template's `postgres` owner. Before mainnet, create a restricted app role and review table/index creation permissions; for testnet the current user is sufficient.
- Backups contain app rows including served payloads and retry notes. Store them only in a private repository or encrypted storage, keep local backups mode `600`, and delete temporary copies after tests.
- No mainnet settings, real funds or production keys are added. PITR is unavailable on the current Railway workspace plan; do not claim continuous recovery until a Pro plan or another PITR-capable database is in place.

## 5. Remaining open items

- Production cutover is not done; `web` still uses SQLite until approved.
- Scheduled Postgres backup/restore workflow is not added yet; only the scripts and manual checks exist. PITR is unavailable on the current plan.
- No live overwrite restore into the production Postgres `public` schema has been tested; restore checks use temporary schemas and drop them.
- Logical backup does not include `db_locks` (leases are ephemeral). The migration does not alter existing tables or add schema migrations; the store's `POSTGRES_SCHEMA` creates missing tables only.
- The migration inserts rows one at a time; this took about 27 s for 141 rows over an SSH tunnel. Batch inserts can be added if data grows, but the 141-row set is small.
- ntfy keeps its own SQLite files and is covered by the existing volume backup workflow, not by the Postgres scripts.
