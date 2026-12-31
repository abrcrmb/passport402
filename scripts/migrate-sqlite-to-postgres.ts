#!/usr/bin/env tsx
/**
 * Copy the web app data from a SQLite file into Postgres (DATABASE_URL).
 *
 * Testnet only. Copies invoices, demo_runs, demo_ip_runs and kv, verifies
 * counts and canonical row hashes, resets the demo_runs sequence and skips
 * ephemeral db_locks. Fails if the target already has data unless --replace is
 * passed. Use --schema <name> to target an isolated schema (created if needed).
 *
 * Usage:
 *   DATABASE_URL=... npx tsx scripts/migrate-sqlite-to-postgres.ts --source <passport.db> [--schema <name>] [--replace]
 */
import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Client } from "pg";
import { POSTGRES_SCHEMA, openPostgresInvoiceDb } from "../packages/sdk/src/postgres.ts";
import {
  APP_TABLES,
  APP_TABLE_SPECS,
  canonicalDigest,
  normalizeRow,
  scopedDatabaseUrl,
  type AppTable,
} from "./lib/app-data.ts";

function parseArgs(argv: string[]): { help: boolean; source?: string; schema?: string; replace: boolean } {
  const result: { help: boolean; source?: string; schema?: string; replace: boolean } = { help: false, replace: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") result.help = true;
    else if (arg === "--source") result.source = argv[++i];
    else if (arg === "--schema") result.schema = argv[++i];
    else if (arg === "--replace") result.replace = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return result;
}

function readSqliteRows(sourcePath: string): Record<AppTable, Record<string, unknown>[]> {
  if (!statSync(sourcePath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("Source SQLite file does not exist.");
  }
  const db = new DatabaseSync(sourcePath);
  try {
    const integrity = db
      .prepare("PRAGMA integrity_check")
      .all()
      .map((row) => String(Object.values(row)[0]))
      .join("; ");
    if (integrity !== "ok") throw new Error(`SQLite integrity_check failed: ${integrity}`);
    const out = {} as Record<AppTable, Record<string, unknown>[]>;
    for (const table of APP_TABLES) {
      const columns = APP_TABLE_SPECS[table].columns.join(", ");
      out[table] = db.prepare(`SELECT ${columns} FROM "${table}"`).all() as Record<string, unknown>[];
    }
    return out;
  } finally {
    db.close();
  }
}

async function targetCounts(client: Client): Promise<number> {
  let total = 0;
  for (const table of APP_TABLES) {
    const result = await client.query<{ n: string }>(`SELECT COUNT(*) AS n FROM "${table}"`);
    total += Number(result.rows[0]?.n ?? 0);
  }
  return total;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("Usage: DATABASE_URL=... tsx scripts/migrate-sqlite-to-postgres.ts --source <passport.db> [--schema <name>] [--replace]");
    return;
  }
  if (!args.source) throw new Error("--source <path> is required.");
  const databaseUrl = (process.env.DATABASE_URL ?? "").trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is required.");
  if (args.schema && !/^[a-z_][a-z0-9_]*$/.test(args.schema)) {
    throw new Error("--schema must be a simple lowercase identifier.");
  }
  const sourceRows = readSqliteRows(args.source);
  const sourceCounts = Object.fromEntries(
    APP_TABLES.map((table) => [table, sourceRows[table].length]),
  ) as Record<AppTable, number>;
  const sourceDigests = Object.fromEntries(
    APP_TABLES.map((table) => [table, canonicalDigest(table, sourceRows[table])]),
  ) as Record<AppTable, string>;

  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 20_000 });
  await client.connect();
  let committed = false;
  try {
    await client.query("BEGIN");
    if (args.schema) {
      await client.query(`CREATE SCHEMA IF NOT EXISTS "${args.schema}"`);
      await client.query(`SET LOCAL search_path TO "${args.schema}"`);
    }
    await client.query(POSTGRES_SCHEMA);
    const existing = await targetCounts(client);
    if (existing > 0 && !args.replace) {
      throw new Error("Target Postgres schema already has app data. Pass --replace to replace it.");
    }
    if (args.replace) {
      await client.query("TRUNCATE TABLE invoices, demo_runs, demo_ip_runs, kv, db_locks RESTART IDENTITY");
    } else {
      await client.query("DELETE FROM db_locks");
    }

    for (const table of APP_TABLES) {
      const columns = APP_TABLE_SPECS[table].columns;
      const placeholders = columns.map((_, index) => `$${index + 1}`).join(", ");
      const insertSql = `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(", ")}) VALUES (${placeholders})`;
      for (const row of sourceRows[table]) {
        const normalized = normalizeRow(table, row);
        await client.query(insertSql, columns.map((column) => normalized[column]));
      }
    }

    const seqResult = await client.query<{ seq: string | null }>(
      "SELECT pg_get_serial_sequence('demo_runs', 'id') AS seq",
    );
    const sequence = seqResult.rows[0]?.seq;
    if (!sequence) throw new Error("Could not find the demo_runs id sequence.");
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
      if (count !== sourceCounts[table] || digest !== sourceDigests[table]) {
        throw new Error(
          `Verification failed for ${table}: source ${sourceCounts[table]} rows/${sourceDigests[table].slice(0, 12)}, target ${count} rows/${digest.slice(0, 12)}.`,
        );
      }
    }
    await client.query("COMMIT");
    committed = true;
  } catch (error) {
    if (!committed) await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }

  const verifyUrl = args.schema ? scopedDatabaseUrl(databaseUrl, args.schema) : databaseUrl;
  const store = openPostgresInvoiceDb(verifyUrl, { max: 1 });
  try {
    const invoiceCount = await store.countInvoicesSince(0);
    if (invoiceCount !== sourceCounts.invoices) {
      throw new Error(`App read check failed: Postgres returned ${invoiceCount} invoices, expected ${sourceCounts.invoices}.`);
    }
    const sample = await store.listInvoices(Math.min(3, sourceCounts.invoices));
    if (sample.length !== Math.min(3, sourceCounts.invoices)) {
      throw new Error("App read check failed: listInvoices returned fewer rows.");
    }
  } finally {
    await store.close();
  }

  const summary = {
    testnetOnly: true,
    source: {
      counts: sourceCounts,
      digests: Object.fromEntries(APP_TABLES.map((table) => [table, sourceDigests[table].slice(0, 12)])),
    },
    target: { schema: args.schema ?? "(search_path)", replaced: args.replace, appReadCheck: "ok" },
  };
  console.log(`[migrate] OK ${JSON.stringify(summary)}`);
}

main().catch((error) => {
  console.error(`[migrate] FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
