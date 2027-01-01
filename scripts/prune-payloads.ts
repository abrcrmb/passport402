#!/usr/bin/env tsx
/**
 * Clear old served payloads and retry notes from the Postgres app tables.
 *
 * Testnet only. Default mode is a dry run. Pass --apply to write changes.
 * Payloads and retry notes older than PAYLOAD_RETENTION_DAYS (default 7) are
 * selected in one transaction; no rows or connection URLs are printed.
 *
 * Usage:
 *   DATABASE_URL=... npm run pg:prune-payloads -- [--days N] [--apply]
 */
import { Client } from "pg";
import {
  DEFAULT_PAYLOAD_RETENTION_DAYS,
  planPayloadRetention,
  retentionCutoffSeconds,
  type RetentionInvoiceRow,
  type RetentionKvRow,
} from "./lib/retention.ts";

function parseArgs(argv: string[]): { help: boolean; apply: boolean; days?: string } {
  const result: { help: boolean; apply: boolean; days?: string } = { help: false, apply: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") result.help = true;
    else if (arg === "--apply") result.apply = true;
    else if (arg === "--days") result.days = argv[++i];
    else if (arg.startsWith("--days=")) result.days = arg.slice("--days=".length);
    else throw new Error(`Unknown option: ${arg}`);
  }
  return result;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("Usage: DATABASE_URL=... npm run pg:prune-payloads -- [--days N] [--apply]");
    return;
  }
  const databaseUrl = (process.env.DATABASE_URL ?? "").trim();
  if (!databaseUrl) throw new Error("DATABASE_URL is required.");
  const days = Number(args.days ?? process.env.PAYLOAD_RETENTION_DAYS ?? DEFAULT_PAYLOAD_RETENTION_DAYS);
  const cutoff = retentionCutoffSeconds(Math.floor(Date.now() / 1000), days);

  const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 20_000 });
  await client.connect();
  let committed = false;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '15s'");
    const invoices = await client.query<RetentionInvoiceRow>(
      "SELECT id, status, served_at, served_payload FROM invoices",
    );
    const kvRows = await client.query<RetentionKvRow>(
      "SELECT key, value FROM kv WHERE key LIKE $1",
      ["retry_note:%"],
    );
    const plan = planPayloadRetention(invoices.rows, kvRows.rows, cutoff);
    if (args.apply) {
      if (plan.invoiceIds.length > 0) {
        await client.query(
          "UPDATE invoices SET served_payload = NULL WHERE id = ANY($1::text[]) AND served_payload IS NOT NULL",
          [plan.invoiceIds],
        );
      }
      if (plan.retryNoteKeys.length > 0) {
        await client.query("DELETE FROM kv WHERE key = ANY($1::text[])", [plan.retryNoteKeys]);
      }
      await client.query("COMMIT");
      committed = true;
    } else {
      await client.query("ROLLBACK");
      committed = true;
    }
    console.log(
      `[pg-prune-payloads] ${args.apply ? "OK" : "DRY RUN"} cutoff=${cutoff} days=${days}` +
        ` payloads=${plan.invoiceIds.length} retryNotes=${plan.retryNoteKeys.length} applied=${args.apply}`,
    );
  } catch (error) {
    if (!committed) await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(`[pg-prune-payloads] FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
