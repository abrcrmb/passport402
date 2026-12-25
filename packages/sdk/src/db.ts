/**
 * SQLite invoice book for the seller and scripts. Server only.
 * Uses the built-in `node:sqlite` module (Node 22.12+), so there is no native build.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Invoice, InvoicePatch, InvoiceStatus, InvoiceStore } from "./types.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  resource TEXT NOT NULL,
  seller TEXT NOT NULL,
  price6 TEXT NOT NULL,
  price7 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('challenged','proof_received','paid','served','failed')),
  created_at INTEGER NOT NULL,
  proof_at INTEGER,
  paid_at INTEGER,
  served_at INTEGER,
  base_tx TEXT,
  lz_guid TEXT,
  stellar_tx TEXT,
  served_payload TEXT
);
CREATE INDEX IF NOT EXISTS idx_invoices_created ON invoices(created_at DESC);

CREATE TABLE IF NOT EXISTS demo_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  invoice_id TEXT,
  status TEXT NOT NULL,
  error TEXT
);

CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS demo_ip_runs (
  ip_hash TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_demo_ip_runs ON demo_ip_runs(ip_hash, at);
`;

interface InvoiceRow {
  id: string;
  resource: string;
  seller: string;
  price6: string;
  price7: string;
  status: string;
  created_at: number;
  proof_at: number | null;
  paid_at: number | null;
  served_at: number | null;
  base_tx: string | null;
  lz_guid: string | null;
  stellar_tx: string | null;
  served_payload: string | null;
}

const PATCH_COLUMNS: Record<keyof InvoicePatch, string> = {
  resource: "resource",
  seller: "seller",
  price6: "price6",
  price7: "price7",
  status: "status",
  createdAt: "created_at",
  proofAt: "proof_at",
  paidAt: "paid_at",
  servedAt: "served_at",
  baseTx: "base_tx",
  lzGuid: "lz_guid",
  stellarTx: "stellar_tx",
  servedPayload: "served_payload",
};

const INVOICE_STATUSES: readonly InvoiceStatus[] = [
  "challenged",
  "proof_received",
  "paid",
  "served",
  "failed",
];

function rowToInvoice(row: InvoiceRow): Invoice {
  return {
    id: row.id,
    resource: row.resource,
    seller: row.seller,
    price6: row.price6,
    price7: row.price7,
    status: row.status as InvoiceStatus,
    createdAt: Number(row.created_at),
    proofAt: row.proof_at === null ? null : Number(row.proof_at),
    paidAt: row.paid_at === null ? null : Number(row.paid_at),
    servedAt: row.served_at === null ? null : Number(row.served_at),
    baseTx: row.base_tx,
    lzGuid: row.lz_guid,
    stellarTx: row.stellar_tx,
    servedPayload: row.served_payload,
  };
}

export interface InvoiceDatabase extends InvoiceStore {
  pruneUnpaidInvoices(before: number): number;
  countInvoicesSince(since: number): number;
  listInvoices(limit?: number): Invoice[];
  insertDemoRun(run: { at: number; invoiceId?: string | null; status: string; error?: string | null }): void;
  countDemoRunsSince(since: number): number;
  insertDemoIpRun(ipHash: string, at: number): void;
  countDemoIpRunsSince(ipHash: string, since: number): number;
  kvGet(key: string): string | undefined;
  kvSet(key: string, value: string): void;
  close(): void;
}

export function openInvoiceDb(path: string = ":memory:"): InvoiceDatabase {
  if (path !== ":memory:" && !path.startsWith("file:")) {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new DatabaseSync(path);
  // Next.js build workers can import several routes at the same time. Each
  // opens the same file and runs the schema; wait for the lock instead of
  // failing the build with "database is locked".
  db.exec("PRAGMA busy_timeout = 10000;");
  db.exec(SCHEMA);

  const insertStmt = db.prepare(
    `INSERT INTO invoices (
      id, resource, seller, price6, price7, status, created_at, proof_at, paid_at, served_at,
      base_tx, lz_guid, stellar_tx, served_payload
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const getStmt = db.prepare("SELECT * FROM invoices WHERE id = ?");
  const listStmt = db.prepare("SELECT * FROM invoices ORDER BY created_at DESC, rowid DESC LIMIT ?");
  const pruneStmt = db.prepare(
    "DELETE FROM invoices WHERE status IN ('challenged','proof_received') AND created_at < ?",
  );
  const countSinceStmt = db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE created_at >= ?");
  const insertRunStmt = db.prepare(
    "INSERT INTO demo_runs (at, invoice_id, status, error) VALUES (?, ?, ?, ?)",
  );
  const countRunsStmt = db.prepare("SELECT COUNT(*) AS n FROM demo_runs WHERE at >= ? AND status != 'running'");
  const insertIpRunStmt = db.prepare("INSERT INTO demo_ip_runs (ip_hash, at) VALUES (?, ?)");
  const countIpRunsStmt = db.prepare("SELECT COUNT(*) AS n FROM demo_ip_runs WHERE ip_hash = ? AND at >= ?");
  const kvGetStmt = db.prepare("SELECT value FROM kv WHERE key = ?");
  const kvSetStmt = db.prepare(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );

  return {
    createInvoice(invoice: Invoice): void {
      if (!INVOICE_STATUSES.includes(invoice.status)) {
        throw new Error(`Invalid invoice status: ${invoice.status}`);
      }
      insertStmt.run(
        invoice.id,
        invoice.resource,
        invoice.seller,
        invoice.price6,
        invoice.price7,
        invoice.status,
        invoice.createdAt,
        invoice.proofAt,
        invoice.paidAt,
        invoice.servedAt,
        invoice.baseTx,
        invoice.lzGuid,
        invoice.stellarTx,
        invoice.servedPayload,
      );
    },

    getInvoice(id: string): Invoice | undefined {
      const row = getStmt.get(id) as InvoiceRow | undefined;
      return row ? rowToInvoice(row) : undefined;
    },

    pruneUnpaidInvoices(before: number): number {
      const result = pruneStmt.run(before);
      return Number(result.changes);
    },

    countInvoicesSince(since: number): number {
      const row = countSinceStmt.get(since) as { n: number } | undefined;
      return Number(row?.n ?? 0);
    },

    updateInvoice(id: string, patch: InvoicePatch): void {
      const sets: string[] = [];
      const values: SQLInputValue[] = [];
      for (const key of Object.keys(PATCH_COLUMNS) as (keyof InvoicePatch)[]) {
        if (!(key in patch)) continue;
        const value = patch[key];
        if (value === undefined) continue;
        if (key === "status" && !INVOICE_STATUSES.includes(value as InvoiceStatus)) {
          throw new Error(`Invalid invoice status: ${String(value)}`);
        }
        sets.push(`${PATCH_COLUMNS[key]} = ?`);
        values.push(value as SQLInputValue);
      }
      if (sets.length === 0) return;
      values.push(id);
      db.prepare(`UPDATE invoices SET ${sets.join(", ")} WHERE id = ?`).run(...values);
    },

    listInvoices(limit = 20): Invoice[] {
      const rows = listStmt.all(limit) as unknown as InvoiceRow[];
      return rows.map(rowToInvoice);
    },

    insertDemoRun(run): void {
      insertRunStmt.run(run.at, run.invoiceId ?? null, run.status, run.error ?? null);
    },

    countDemoRunsSince(since: number): number {
      const row = countRunsStmt.get(since) as { n: number } | undefined;
      return Number(row?.n ?? 0);
    },

    insertDemoIpRun(ipHash: string, at: number): void {
      insertIpRunStmt.run(ipHash, at);
    },

    countDemoIpRunsSince(ipHash: string, since: number): number {
      const row = countIpRunsStmt.get(ipHash, since) as { n: number } | undefined;
      return Number(row?.n ?? 0);
    },

    kvGet(key: string): string | undefined {
      const row = kvGetStmt.get(key) as { value: string } | undefined;
      return row?.value;
    },

    kvSet(key: string, value: string): void {
      kvSetStmt.run(key, value);
    },

    close(): void {
      db.close();
    },
  };
}

/** In-memory store for tests. Same contract as the SQLite store. */
export function createMemoryInvoiceStore(): InvoiceStore {
  const invoices = new Map<string, Invoice>();
  return {
    createInvoice(invoice: Invoice): void {
      invoices.set(invoice.id, { ...invoice });
    },
    getInvoice(id: string): Invoice | undefined {
      const invoice = invoices.get(id);
      return invoice ? { ...invoice } : undefined;
    },
    updateInvoice(id: string, patch: InvoicePatch): void {
      const current = invoices.get(id);
      if (!current) return;
      invoices.set(id, { ...current, ...patch, id });
    },
    pruneUnpaidInvoices(before: number): number {
      let removed = 0;
      for (const [id, invoice] of invoices) {
        if ((invoice.status === "challenged" || invoice.status === "proof_received") && invoice.createdAt < before) {
          invoices.delete(id);
          removed += 1;
        }
      }
      return removed;
    },
    countInvoicesSince(since: number): number {
      let count = 0;
      for (const invoice of invoices.values()) {
        if (invoice.createdAt >= since) count += 1;
      }
      return count;
    },
  };
}
