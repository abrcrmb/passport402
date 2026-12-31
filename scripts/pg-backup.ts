#!/usr/bin/env tsx
/**
 * Logical backup of the Postgres app tables to a JSON file.
 *
 * Testnet only. Exports invoices, demo_runs, demo_ip_runs and kv with row
 * counts and canonical SHA-256 digests. It does not export ephemeral db_locks.
 * The output contains app data (including served payloads), so treat it as
 * sensitive and keep it out of git.
 *
 * Usage:
 *   DATABASE_URL=... npx tsx scripts/pg-backup.ts --out ./backup/pg.json
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Client } from "pg";
import {
  APP_TABLES,
  APP_TABLE_SPECS,
  buildPgBackup,
  validatePgBackup,
  type AppTable,
} from "./lib/app-data.ts";

function parseArgs(argv: string[]): { help: boolean; out?: string } {
  const result: { help: boolean; out?: string } = { help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") result.help = true;
    else if (arg === "--out") result.out = argv[++i];
    else throw new Error(`Unknown option: ${arg}`);
  }
  return result;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("Usage: DATABASE_URL=... tsx scripts/pg-backup.ts --out <backup.json>");
    return;
  }
  if (!args.out) throw new Error("--out <path> is required.");
  const databaseUrl = (process.env.DATABASE_URL ?? "").trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is required.");

  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 20_000 });
  await client.connect();
  const tableRows = {} as Record<AppTable, Record<string, unknown>[]>;
  try {
    for (const table of APP_TABLES) {
      const columns = APP_TABLE_SPECS[table].columns.map((column) => `"${column}"`).join(", ");
      const result = await client.query<Record<string, unknown>>(`SELECT ${columns} FROM "${table}"`);
      tableRows[table] = result.rows;
    }
  } finally {
    await client.end().catch(() => undefined);
  }

  const backup = buildPgBackup(tableRows);
  const errors = validatePgBackup(backup);
  if (errors.length > 0) throw new Error(`Built backup is invalid: ${errors.join(" ")}`);
  const data = Buffer.from(`${JSON.stringify(backup, null, 2)}\n`, "utf8");
  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, data, { mode: 0o600 });
  chmodSync(args.out, 0o600);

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
    `[pg-backup] OK file=${args.out} bytes=${data.length} createdAt=${backup.createdAt} ${JSON.stringify(summary)}`,
  );
}

main().catch((error) => {
  console.error(`[pg-backup] FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
