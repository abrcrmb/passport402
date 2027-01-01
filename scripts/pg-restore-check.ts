#!/usr/bin/env tsx
/**
 * Restore a logical Postgres backup into a fresh temporary schema and verify it.
 *
 * Testnet only. Validates the backup manifest, creates a new schema in the
 * target database, restores all app tables, checks row counts and canonical
 * SHA-256 digests, checks the app store can read the restored data, then drops
 * the temporary schema (unless --keep is passed). It never writes to the
 * existing app schema.
 *
 * Usage:
 *   DATABASE_URL=... npx tsx scripts/pg-restore-check.ts --backup ./backup/pg.json [--keep]
 */
import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { Client } from "pg";
import { POSTGRES_SCHEMA, openPostgresInvoiceDb } from "../packages/sdk/src/postgres.ts";
import {
  APP_TABLES,
  APP_TABLE_SPECS,
  canonicalDigest,
  insertTableRows,
  scopedDatabaseUrl,
  validatePgBackup,
  type AppTable,
  type PgBackupFile,
} from "./lib/app-data.ts";
import { decryptBackupBytes, isEncryptedBackupBytes } from "./lib/backup-crypto.ts";

function parseArgs(argv: string[]): { help: boolean; backup?: string; keep: boolean } {
  const result: { help: boolean; backup?: string; keep: boolean } = { help: false, keep: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") result.help = true;
    else if (arg === "--backup") result.backup = argv[++i];
    else if (arg === "--keep") result.keep = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return result;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("Usage: DATABASE_URL=... tsx scripts/pg-restore-check.ts --backup <backup.json> [--keep]");
    return;
  }
  if (!args.backup || !statSync(args.backup, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("--backup <path> is required and must exist.");
  }
  const databaseUrl = (process.env.DATABASE_URL ?? "").trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is required.");

  let backup: PgBackupFile;
  try {
    let raw: Buffer = readFileSync(args.backup);
    if (isEncryptedBackupBytes(raw)) {
      const key = (process.env.BACKUP_ENCRYPTION_KEY ?? "").trim();
      if (!key) throw new Error("Backup is encrypted; set BACKUP_ENCRYPTION_KEY to restore it.");
      raw = decryptBackupBytes(raw, key);
    }
    backup = JSON.parse(raw.toString("utf8")) as PgBackupFile;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Backup is encrypted")) throw error;
    if (error instanceof Error && error.message.startsWith("Backup decryption failed")) throw error;
    throw new Error("Backup file is not valid JSON.");
  }
  const backupErrors = validatePgBackup(backup);
  if (backupErrors.length > 0) throw new Error(`Backup is invalid: ${backupErrors.join(" ")}`);

  const schema = `restore_check_${Date.now()}_${randomBytes(3).toString("hex")}`;
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 20_000 });
  await client.connect();
  let created = false;
  let committed = false;
  try {
    await client.query("BEGIN");
    await client.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    await client.query(`SET LOCAL search_path TO "${schema}"`);
    await client.query(POSTGRES_SCHEMA);

    for (const table of APP_TABLES) {
      await insertTableRows(client, table, backup.tables[table].rows as unknown as Record<string, unknown>[]);
    }

    const seqResult = await client.query<{ seq: string | null }>(
      "SELECT pg_get_serial_sequence('demo_runs', 'id') AS seq",
    );
    const sequence = seqResult.rows[0]?.seq;
    if (!sequence) throw new Error("Could not find the restored demo_runs id sequence.");
    const maxResult = await client.query<{ max: string | null }>("SELECT MAX(id) AS max FROM demo_runs");
    const maxId = maxResult.rows[0]?.max ?? null;
    if (maxId === null) {
      await client.query("SELECT setval($1::regclass, 1, false)", [sequence]);
    } else {
      await client.query("SELECT setval($1::regclass, $2::bigint, true)", [sequence, String(maxId)]);
    }

    for (const table of APP_TABLES) {
      const columns = APP_TABLE_SPECS[table].columns;
      const result = await client.query<Record<string, unknown>>(
        `SELECT ${columns.map((column) => `"${column}"`).join(", ")} FROM "${table}"`,
      );
      const count = result.rows.length;
      const digest = canonicalDigest(table, result.rows);
      if (count !== backup.tables[table].rowCount || digest !== backup.tables[table].sha256) {
        throw new Error(
          `Restore verification failed for ${table}: expected ${backup.tables[table].rowCount} rows/${backup.tables[table].sha256.slice(0, 12)}, got ${count} rows/${digest.slice(0, 12)}.`,
        );
      }
    }
    await client.query("COMMIT");
    committed = true;
  } catch (error) {
    if (!committed) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (created) await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
    }
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }

  const verifyUrl = scopedDatabaseUrl(databaseUrl, schema);
  const store = openPostgresInvoiceDb(verifyUrl, { max: 1 });
  let appReadOk = false;
  try {
    const count = await store.countInvoicesSince(0);
    if (count !== backup.tables.invoices.rowCount) {
      throw new Error(`Restored app read count ${count} does not match backup ${backup.tables.invoices.rowCount}.`);
    }
    const sample = await store.listInvoices(Math.min(2, count));
    if (sample.length !== Math.min(2, count)) throw new Error("Restored app read returned fewer rows.");
    appReadOk = true;
  } finally {
    await store.close();
    if (!args.keep) {
      const cleanup = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 20_000 });
      await cleanup.connect();
      try {
        await cleanup.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await cleanup.end().catch(() => undefined);
      }
    }
  }

  const summary = Object.fromEntries(
    APP_TABLES.map((table) => [
      table,
      {
        rows: backup.tables[table].rowCount,
        sha256: backup.tables[table].sha256.slice(0, 12),
      },
    ]),
  );
  console.log(
    `[pg-restore-check] OK schema=${schema} dropped=${!args.keep} appReadCheck=${appReadOk ? "ok" : "fail"} ${JSON.stringify(summary)}`,
  );
}

main().catch((error) => {
  console.error(`[pg-restore-check] FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
