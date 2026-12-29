/**
 * SQLite invoice book for local tests and local runs. Server only.
 * Uses the built-in `node:sqlite` module (Node 22.12+), so there is no native build.
 * The Postgres store in `postgres.ts` implements the same async interface.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Invoice, InvoicePatch, InvoiceStatus, InvoiceStore } from "./types.ts";

export const DEFAULT_LOCK_TTL_SECONDS = 300;

export interface LockOptions {
  /** Lease length in seconds. Default: 300. */
  ttlSeconds?: number;
  /** Unix seconds for tests. Default: current time. */
  now?: number;
}

export interface DatabaseLock {
  readonly name: string;
  readonly token: string;
  readonly expiresAt: number;
  release(): Promise<void>;
}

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

CREATE TABLE IF NOT EXISTS db_locks (
  name TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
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

/** Column names shared by the SQLite and Postgres invoice stores. */
export const PATCH_COLUMNS: Record<keyof InvoicePatch, string> = {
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

export const INVOICE_STATUSES: readonly InvoiceStatus[] = [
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
  createInvoice(invoice: Invoice): Promise<void>;
  getInvoice(id: string): Promise<Invoice | undefined>;
  updateInvoice(id: string, patch: InvoicePatch): Promise<void>;
  pruneUnpaidInvoices(before: number): Promise<number>;
  countInvoicesSince(since: number): Promise<number>;
  listInvoices(limit?: number): Promise<Invoice[]>;
  insertDemoRun(run: { at: number; invoiceId?: string | null; status: string; error?: string | null }): Promise<void>;
  countDemoRunsSince(since: number): Promise<number>;
  insertDemoIpRun(ipHash: string, at: number): Promise<void>;
  countDemoIpRunsSince(ipHash: string, since: number): Promise<number>;
  kvGet(key: string): Promise<string | undefined>;
  kvSet(key: string, value: string): Promise<void>;
  /** Try to take one named lease. Returns null when another holder has a live lease. */
  acquireLock(name: string, options?: LockOptions): Promise<DatabaseLock | null>;
  /** True while a live lease exists for this name. */
  isLockHeld(name: string, now?: number): Promise<boolean>;
  close(): void | Promise<void>;
}

/** Build one lease record. Shared by SQLite and Postgres so expiry rules match. */
export function lockValues(
  name: string,
  options: LockOptions = {},
): { name: string; token: string; now: number; expiresAt: number } {
  if (!name.trim()) throw new Error("Lock name must not be empty.");
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_LOCK_TTL_SECONDS;
  if (!Number.isFinite(now)) throw new Error("Lock now must be a finite number of seconds.");
  if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error("Lock ttlSeconds must be a positive number.");
  }
  // A positive sub-second TTL must still last at least one second; flooring it
  // would create a lease that is already expired when acquireLock returns.
  const ttl = Math.max(1, Math.ceil(ttlSeconds));
  return {
    name,
    token: randomBytes(16).toString("hex"),
    now: Math.floor(now),
    expiresAt: Math.floor(now) + ttl,
  };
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
  const listStmt = db.prepare("SELECT * FROM invoices ORDER BY created_at DESC, id DESC LIMIT ?");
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
  const acquireLockStmt = db.prepare(
    `INSERT INTO db_locks (name, token, expires_at) VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at
     WHERE db_locks.expires_at <= ?`,
  );
  const releaseLockStmt = db.prepare("DELETE FROM db_locks WHERE name = ? AND token = ?");
  const lockHeldStmt = db.prepare("SELECT 1 AS held FROM db_locks WHERE name = ? AND expires_at > ? LIMIT 1");

  return {
    async createInvoice(invoice: Invoice): Promise<void> {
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

    async getInvoice(id: string): Promise<Invoice | undefined> {
      const row = getStmt.get(id) as InvoiceRow | undefined;
      return row ? rowToInvoice(row) : undefined;
    },

    async pruneUnpaidInvoices(before: number): Promise<number> {
      const result = pruneStmt.run(before);
      return Number(result.changes);
    },

    async countInvoicesSince(since: number): Promise<number> {
      const row = countSinceStmt.get(since) as { n: number } | undefined;
      return Number(row?.n ?? 0);
    },

    async updateInvoice(id: string, patch: InvoicePatch): Promise<void> {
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

    async listInvoices(limit = 20): Promise<Invoice[]> {
      const rows = listStmt.all(Math.max(0, Math.floor(limit))) as unknown as InvoiceRow[];
      return rows.map(rowToInvoice);
    },

    async insertDemoRun(run): Promise<void> {
      insertRunStmt.run(run.at, run.invoiceId ?? null, run.status, run.error ?? null);
    },

    async countDemoRunsSince(since: number): Promise<number> {
      const row = countRunsStmt.get(since) as { n: number } | undefined;
      return Number(row?.n ?? 0);
    },

    async insertDemoIpRun(ipHash: string, at: number): Promise<void> {
      insertIpRunStmt.run(ipHash, at);
    },

    async countDemoIpRunsSince(ipHash: string, since: number): Promise<number> {
      const row = countIpRunsStmt.get(ipHash, since) as { n: number } | undefined;
      return Number(row?.n ?? 0);
    },

    async kvGet(key: string): Promise<string | undefined> {
      const row = kvGetStmt.get(key) as { value: string } | undefined;
      return row?.value;
    },

    async kvSet(key: string, value: string): Promise<void> {
      kvSetStmt.run(key, value);
    },

    async acquireLock(name: string, options: LockOptions = {}): Promise<DatabaseLock | null> {
      const lock = lockValues(name, options);
      const result = acquireLockStmt.run(lock.name, lock.token, lock.expiresAt, lock.now);
      if (Number(result.changes) === 0) return null;
      return {
        name: lock.name,
        token: lock.token,
        expiresAt: lock.expiresAt,
        async release(): Promise<void> {
          releaseLockStmt.run(lock.name, lock.token);
        },
      };
    },

    async isLockHeld(name: string, now: number = Math.floor(Date.now() / 1000)): Promise<boolean> {
      const row = lockHeldStmt.get(name, Math.floor(now)) as { held: number } | undefined;
      return Boolean(row);
    },

    close(): void {
      db.close();
    },
  };
}

/** In-memory store for tests. Same async contract as the SQLite store. */
export function createMemoryInvoiceStore(): InvoiceStore {
  const invoices = new Map<string, Invoice>();
  return {
    async createInvoice(invoice: Invoice): Promise<void> {
      invoices.set(invoice.id, { ...invoice });
    },
    async getInvoice(id: string): Promise<Invoice | undefined> {
      const invoice = invoices.get(id);
      return invoice ? { ...invoice } : undefined;
    },
    async updateInvoice(id: string, patch: InvoicePatch): Promise<void> {
      const current = invoices.get(id);
      if (!current) return;
      invoices.set(id, { ...current, ...patch, id });
    },
    async pruneUnpaidInvoices(before: number): Promise<number> {
      let removed = 0;
      for (const [id, invoice] of invoices) {
        if ((invoice.status === "challenged" || invoice.status === "proof_received") && invoice.createdAt < before) {
          invoices.delete(id);
          removed += 1;
        }
      }
      return removed;
    },
    async countInvoicesSince(since: number): Promise<number> {
      let count = 0;
      for (const invoice of invoices.values()) {
        if (invoice.createdAt >= since) count += 1;
      }
      return count;
    },
  };
}
