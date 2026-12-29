/**
 * Postgres invoice book for a shared hosted seller. Server only.
 * Keeps the same async methods as the SQLite store and adds row leases for
 * locks shared across app instances.
 */
import { Pool, type QueryResultRow } from "pg";
import {
  DEFAULT_LOCK_TTL_SECONDS,
  type DatabaseLock,
  type InvoiceDatabase,
  type LockOptions,
} from "./db.ts";
import type { Invoice, InvoicePatch, InvoiceStatus } from "./types.ts";

export const POSTGRES_SCHEMA = `
CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  resource TEXT NOT NULL,
  seller TEXT NOT NULL,
  price6 TEXT NOT NULL,
  price7 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('challenged','proof_received','paid','served','failed')),
  created_at BIGINT NOT NULL,
  proof_at BIGINT,
  paid_at BIGINT,
  served_at BIGINT,
  base_tx TEXT,
  lz_guid TEXT,
  stellar_tx TEXT,
  served_payload TEXT
);
CREATE INDEX IF NOT EXISTS idx_invoices_created ON invoices(created_at DESC);

CREATE TABLE IF NOT EXISTS demo_runs (
  id BIGSERIAL PRIMARY KEY,
  at BIGINT NOT NULL,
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
  at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_demo_ip_runs ON demo_ip_runs(ip_hash, at);

CREATE TABLE IF NOT EXISTS db_locks (
  name TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
`;

interface InvoiceRow {
  id: string;
  resource: string;
  seller: string;
  price6: string;
  price7: string;
  status: string;
  created_at: string | number;
  proof_at: string | number | null;
  paid_at: string | number | null;
  served_at: string | number | null;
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

function numberOrNull(value: string | number | null): number | null {
  return value === null ? null : Number(value);
}

function rowToInvoice(row: InvoiceRow): Invoice {
  return {
    id: row.id,
    resource: row.resource,
    seller: row.seller,
    price6: row.price6,
    price7: row.price7,
    status: row.status as InvoiceStatus,
    createdAt: Number(row.created_at),
    proofAt: numberOrNull(row.proof_at),
    paidAt: numberOrNull(row.paid_at),
    servedAt: numberOrNull(row.served_at),
    baseTx: row.base_tx,
    lzGuid: row.lz_guid,
    stellarTx: row.stellar_tx,
    servedPayload: row.served_payload,
  };
}

function lockValues(name: string, options: LockOptions = {}): { name: string; token: string; now: number; expiresAt: number } {
  if (!name.trim()) throw new Error("Lock name must not be empty.");
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const ttlSeconds = options.ttlSeconds ?? DEFAULT_LOCK_TTL_SECONDS;
  if (!Number.isFinite(now) || !Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error("Lock ttlSeconds must be a positive number.");
  }
  return {
    name,
    token: randomToken(),
    now: Math.floor(now),
    expiresAt: Math.floor(now) + Math.floor(ttlSeconds),
  };
}

function randomToken(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class PostgresInvoiceDatabase implements InvoiceDatabase {
  private schemaReady: Promise<void> | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly schema: string = POSTGRES_SCHEMA,
  ) {}

  private ready(): Promise<void> {
    if (!this.schemaReady) {
      this.schemaReady = this.pool
        .query(this.schema)
        .then(() => undefined)
        .catch((error: unknown) => {
          this.schemaReady = null;
          throw error;
        });
    }
    return this.schemaReady;
  }

  private async query<R extends QueryResultRow>(text: string, values: unknown[] = []) {
    await this.ready();
    return this.pool.query<R>(text, values);
  }

  async createInvoice(invoice: Invoice): Promise<void> {
    if (!INVOICE_STATUSES.includes(invoice.status)) {
      throw new Error(`Invalid invoice status: ${invoice.status}`);
    }
    await this.query(
      `INSERT INTO invoices (
        id, resource, seller, price6, price7, status, created_at, proof_at, paid_at, served_at,
        base_tx, lz_guid, stellar_tx, served_payload
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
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
      ],
    );
  }

  async getInvoice(id: string): Promise<Invoice | undefined> {
    const result = await this.query<InvoiceRow>("SELECT * FROM invoices WHERE id = $1", [id]);
    const row = result.rows[0];
    return row ? rowToInvoice(row) : undefined;
  }

  async updateInvoice(id: string, patch: InvoicePatch): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const key of Object.keys(PATCH_COLUMNS) as (keyof InvoicePatch)[]) {
      if (!(key in patch)) continue;
      const value = patch[key];
      if (value === undefined) continue;
      if (key === "status" && !INVOICE_STATUSES.includes(value as InvoiceStatus)) {
        throw new Error(`Invalid invoice status: ${String(value)}`);
      }
      values.push(value);
      sets.push(`${PATCH_COLUMNS[key]} = $${values.length}`);
    }
    if (sets.length === 0) return;
    values.push(id);
    await this.query(`UPDATE invoices SET ${sets.join(", ")} WHERE id = $${values.length}`, values);
  }

  async listInvoices(limit = 20): Promise<Invoice[]> {
    const result = await this.query<InvoiceRow>(
      "SELECT * FROM invoices ORDER BY created_at DESC, id DESC LIMIT $1",
      [Math.max(0, Math.floor(limit))],
    );
    return result.rows.map(rowToInvoice);
  }

  async pruneUnpaidInvoices(before: number): Promise<number> {
    const result = await this.query(
      "DELETE FROM invoices WHERE status IN ('challenged','proof_received') AND created_at < $1",
      [before],
    );
    return result.rowCount ?? 0;
  }

  async countInvoicesSince(since: number): Promise<number> {
    const result = await this.query<{ n: string | number }>(
      "SELECT COUNT(*) AS n FROM invoices WHERE created_at >= $1",
      [since],
    );
    return Number(result.rows[0]?.n ?? 0);
  }

  async insertDemoRun(run: { at: number; invoiceId?: string | null; status: string; error?: string | null }): Promise<void> {
    await this.query("INSERT INTO demo_runs (at, invoice_id, status, error) VALUES ($1, $2, $3, $4)", [
      run.at,
      run.invoiceId ?? null,
      run.status,
      run.error ?? null,
    ]);
  }

  async countDemoRunsSince(since: number): Promise<number> {
    const result = await this.query<{ n: string | number }>(
      "SELECT COUNT(*) AS n FROM demo_runs WHERE at >= $1 AND status != 'running'",
      [since],
    );
    return Number(result.rows[0]?.n ?? 0);
  }

  async insertDemoIpRun(ipHash: string, at: number): Promise<void> {
    await this.query("INSERT INTO demo_ip_runs (ip_hash, at) VALUES ($1, $2)", [ipHash, at]);
  }

  async countDemoIpRunsSince(ipHash: string, since: number): Promise<number> {
    const result = await this.query<{ n: string | number }>(
      "SELECT COUNT(*) AS n FROM demo_ip_runs WHERE ip_hash = $1 AND at >= $2",
      [ipHash, since],
    );
    return Number(result.rows[0]?.n ?? 0);
  }

  async kvGet(key: string): Promise<string | undefined> {
    const result = await this.query<{ value: string }>("SELECT value FROM kv WHERE key = $1", [key]);
    return result.rows[0]?.value;
  }

  async kvSet(key: string, value: string): Promise<void> {
    await this.query(
      "INSERT INTO kv (key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      [key, value],
    );
  }

  async acquireLock(name: string, options: LockOptions = {}): Promise<DatabaseLock | null> {
    const lock = lockValues(name, options);
    const result = await this.query<{ name: string }>(
      `INSERT INTO db_locks (name, token, expires_at) VALUES ($1, $2, $3)
       ON CONFLICT(name) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at
       WHERE db_locks.expires_at <= $4
       RETURNING name`,
      [lock.name, lock.token, lock.expiresAt, lock.now],
    );
    if (result.rowCount === 0 || result.rows.length === 0) return null;
    return {
      name: lock.name,
      token: lock.token,
      expiresAt: lock.expiresAt,
      release: async (): Promise<void> => {
        await this.query("DELETE FROM db_locks WHERE name = $1 AND token = $2", [lock.name, lock.token]);
      },
    };
  }

  async isLockHeld(name: string, now: number = Math.floor(Date.now() / 1000)): Promise<boolean> {
    const result = await this.query<{ held: number }>(
      "SELECT 1 AS held FROM db_locks WHERE name = $1 AND expires_at > $2 LIMIT 1",
      [name, Math.floor(now)],
    );
    return result.rows.length > 0;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export function createPostgresInvoiceDatabase(pool: Pool, schema: string = POSTGRES_SCHEMA): PostgresInvoiceDatabase {
  return new PostgresInvoiceDatabase(pool, schema);
}

export function openPostgresInvoiceDb(
  connectionString: string,
  options: { max?: number } = {},
): PostgresInvoiceDatabase {
  if (!connectionString.trim()) throw new Error("DATABASE_URL is empty.");
  const pool = new Pool({
    connectionString,
    ...(options.max ? { max: options.max } : {}),
  });
  return new PostgresInvoiceDatabase(pool, POSTGRES_SCHEMA);
}
