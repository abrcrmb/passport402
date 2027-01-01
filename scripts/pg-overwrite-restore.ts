#!/usr/bin/env tsx
/**
 * Controlled overwrite restore of the live Postgres app tables from a logical backup.
 *
 * Testnet only. Requires --replace to confirm the destructive write.
 * Before touching the public schema, the backup is restored into a temporary
 * schema and verified (row counts, canonical SHA-256 digests, app reads). Only
 * then are the public app tables overwritten in one transaction, with row and
 * digest checks before COMMIT and an app read check after COMMIT.
 *
 * Usage:
 *   DATABASE_URL=... npx tsx scripts/pg-overwrite-restore.ts --backup <backup.json> --replace
 */
import { randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { Client } from "pg";
import { POSTGRES_SCHEMA, openPostgresInvoiceDb } from "../packages/sdk/src/postgres.ts";
import {
  APP_TABLES,
  APP_TABLE_SPECS,
  canonicalDigest,
  normalizeRow,
  scopedDatabaseUrl,
  validatePgBackup,
  type PgBackupFile,
} from "./lib/app-data.ts";

function parseArgs(argv: string[]): { help: boolean; backup?: string; replace: boolean } {
  const result: { help: boolean; backup?: string; replace: boolean } = { help: false, replace: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") result.help = true;
    else if (arg === "--backup") result.backup = argv[++i];
    else if (arg === "--replace") result.replace = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return result;
}

function quoteIdent(identifier: string): string {
  return `"${identifier.replaceAll('"', '""')}"`;
}

function tableRef(schema: string, table: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error("Schema name is not safe.");
  return `${quoteIdent(schema)}.${quoteIdent(table)}`;
}

async function insertBackupRows(client: Client, backup: PgBackupFile, schema: string): Promise<void> {
  const batchSize = 100;
  for (const table of APP_TABLES) {
    const columns = APP_TABLE_SPECS[table].columns;
    const rows = backup.tables[table].rows.map((row) => normalizeRow(table, row as Record<string, unknown>));
    const target = tableRef(schema, table);
    const columnSql = columns.map((column) => quoteIdent(column)).join(", ");
    for (let start = 0; start < rows.length; start += batchSize) {
      const chunk = rows.slice(start, start + batchSize);
      const params: unknown[] = [];
      const valuesSql = chunk
        .map((row) => {
          const placeholders = columns.map((column) => {
            params.push(row[column]);
            return `$${params.length}`;
          });
          return `(${placeholders.join(", ")})`;
        })
        .join(", ");
      await client.query(`INSERT INTO ${target} (${columnSql}) VALUES ${valuesSql}`, params);
    }
  }
}

async function resetDemoRunsSequence(client: Client, schema: string): Promise<string> {
  const seqResult = await client.query<{ seq: string | null }>(
    "SELECT pg_get_serial_sequence($1::text, 'id') AS seq",
    [`${schema}.demo_runs`],
  );
  const sequence = seqResult.rows[0]?.seq;
  if (!sequence) throw new Error(`Could not find the ${schema}.demo_runs id sequence.`);
  const maxResult = await client.query<{ max: string | null }>(
    `SELECT MAX(id) AS max FROM ${tableRef(schema, "demo_runs")}`,
  );
  const maxId = maxResult.rows[0]?.max ?? null;
  if (maxId === null) {
    await client.query("SELECT setval($1::regclass, 1, false)", [sequence]);
  } else {
    await client.query("SELECT setval($1::regclass, $2::bigint, true)", [sequence, String(maxId)]);
  }
  return sequence;
}

async function verifyTableRows(client: Client, backup: PgBackupFile, schema: string): Promise<void> {
  for (const table of APP_TABLES) {
    const columns = APP_TABLE_SPECS[table].columns;
    const result = await client.query<Record<string, unknown>>(
      `SELECT ${columns.map((column) => quoteIdent(column)).join(", ")} FROM ${tableRef(schema, table)}`,
    );
    const count = result.rows.length;
    const digest = canonicalDigest(table, result.rows);
    if (count !== backup.tables[table].rowCount || digest !== backup.tables[table].sha256) {
      throw new Error(
        `Verification failed for ${schema}.${table}: expected ${backup.tables[table].rowCount} rows/${backup.tables[table].sha256.slice(0, 12)}, got ${count} rows/${digest.slice(0, 12)}.`,
      );
    }
  }
}

async function verifyAppRead(databaseUrl: string, expectedInvoices: number, label: string): Promise<void> {
  const store = openPostgresInvoiceDb(databaseUrl, { max: 1 });
  try {
    const count = await store.countInvoicesSince(0);
    if (count !== expectedInvoices) {
      throw new Error(`${label} app read count ${count} does not match backup ${expectedInvoices}.`);
    }
    const sample = await store.listInvoices(Math.min(2, count));
    if (sample.length !== Math.min(2, count)) {
      throw new Error(`${label} app read returned fewer rows.`);
    }
  } finally {
    await store.close();
  }
}

async function verifyBackupInTempSchema(databaseUrl: string, backup: PgBackupFile): Promise<void> {
  const schema = `overwrite_preflight_${Date.now()}_${randomBytes(3).toString("hex")}`;
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 20_000 });
  await client.connect();
  let created = false;
  let committed = false;
  try {
    await client.query("BEGIN");
    await client.query(`CREATE SCHEMA ${quoteIdent(schema)}`);
    created = true;
    await client.query(`SET LOCAL search_path TO ${quoteIdent(schema)}`);
    await client.query(POSTGRES_SCHEMA);
    await insertBackupRows(client, backup, schema);
    await resetDemoRunsSequence(client, schema);
    await verifyTableRows(client, backup, schema);
    await client.query("COMMIT");
    committed = true;
  } catch (error) {
    if (!committed) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (created) await client.query(`DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`).catch(() => undefined);
    }
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }

  try {
    await verifyAppRead(scopedDatabaseUrl(databaseUrl, schema), backup.tables.invoices.rowCount, "Preflight");
  } finally {
    const cleanup = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 20_000 });
    await cleanup.connect();
    try {
      await cleanup.query(`DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`);
    } finally {
      await cleanup.end().catch(() => undefined);
    }
  }
  console.log(`[pg-overwrite-restore] PRECHECK OK schema=${schema} dropped=true appReadCheck=ok`);
}

async function overwritePublicSchema(databaseUrl: string, backup: PgBackupFile): Promise<void> {
  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 20_000 });
  await client.connect();
  let committed = false;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '15s'");
    for (const table of [...APP_TABLES, "db_locks"]) {
      const exists = await client.query<{ reg: string | null }>("SELECT to_regclass($1::text) AS reg", [
        `public.${table}`,
      ]);
      if (!exists.rows[0]?.reg) throw new Error(`Required table public.${table} does not exist.`);
    }

    const targets = [...APP_TABLES, "db_locks"].map((table) => tableRef("public", table)).join(", ");
    await client.query(`LOCK TABLE ${targets} IN ACCESS EXCLUSIVE MODE`);
    await client.query(`TRUNCATE TABLE ${targets} RESTART IDENTITY`);

    await insertBackupRows(client, backup, "public");
    const sequence = await resetDemoRunsSequence(client, "public");
    await verifyTableRows(client, backup, "public");
    await client.query("COMMIT");
    committed = true;

    await verifyAppRead(databaseUrl, backup.tables.invoices.rowCount, "Post-restore");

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
      `[pg-overwrite-restore] OK schema=public sequence=${sequence} appReadCheck=ok ${JSON.stringify(summary)}`,
    );
  } catch (error) {
    if (!committed) await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: DATABASE_URL=... tsx scripts/pg-overwrite-restore.ts --backup <backup.json> --replace",
    );
    return;
  }
  if (!args.backup || !statSync(args.backup, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("--backup <path> is required and must exist.");
  }
  if (!args.replace) throw new Error("--replace is required to overwrite the public app tables.");
  const databaseUrl = (process.env.DATABASE_URL ?? "").trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is required.");

  let backup: PgBackupFile;
  try {
    backup = JSON.parse(readFileSync(args.backup, "utf8")) as PgBackupFile;
  } catch {
    throw new Error("Backup file is not valid JSON.");
  }
  const backupErrors = validatePgBackup(backup);
  if (backupErrors.length > 0) throw new Error(`Backup is invalid: ${backupErrors.join(" ")}`);

  await verifyBackupInTempSchema(databaseUrl, backup);
  await overwritePublicSchema(databaseUrl, backup);
}

main().catch((error) => {
  console.error(`[pg-overwrite-restore] FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
