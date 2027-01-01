import { describe, expect, it } from "vitest";
import type { Pool } from "pg";
import type { Invoice } from "../types.ts";
import {
  POSTGRES_SCHEMA,
  createPostgresInvoiceDatabase,
  openPostgresInvoiceDb,
  type PostgresInvoiceDatabase,
} from "../postgres.ts";

type Row = Record<string, unknown>;

interface QueryResult {
  rows: Row[];
  rowCount: number;
}

/** Minimal in-memory stand-in for pg.Pool; it checks the SQL shape and parameters. */
class FakePool {
  schemaQueries = 0;
  schemaExists = false;
  queries: { text: string; values: unknown[] }[] = [];
  invoices = new Map<string, Row>();
  kv = new Map<string, string>();
  locks = new Map<string, { name: string; token: string; expires_at: number }>();
  demoRuns: Row[] = [];
  demoIpRuns: Row[] = [];
  ended = false;

  async query(text: string, values: unknown[] = []): Promise<QueryResult> {
    const sql = text.replace(/\s+/g, " ").trim();
    this.queries.push({ text: sql, values });
    if (sql.startsWith("SELECT to_regclass('invoices')")) {
      return { rows: [{ ready: this.schemaExists }], rowCount: 1 };
    }
    if (sql.includes("CREATE TABLE")) {
      this.schemaQueries += 1;
      this.schemaExists = true;
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith("INSERT INTO invoices")) {
      const [id, resource, seller, price6, price7, status, createdAt, proofAt, paidAt, servedAt, baseTx, lzGuid, stellarTx, servedPayload] = values;
      this.invoices.set(String(id), {
        id,
        resource,
        seller,
        price6,
        price7,
        status,
        created_at: String(createdAt),
        proof_at: proofAt === null ? null : String(proofAt),
        paid_at: paidAt === null ? null : String(paidAt),
        served_at: servedAt === null ? null : String(servedAt),
        base_tx: baseTx,
        lz_guid: lzGuid,
        stellar_tx: stellarTx,
        served_payload: servedPayload,
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("SELECT * FROM invoices WHERE id = $1")) {
      const row = this.invoices.get(String(values[0]));
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.startsWith("UPDATE invoices SET")) {
      const setPart = sql.slice("UPDATE invoices SET ".length, sql.indexOf(" WHERE id = "));
      const sets = [...setPart.matchAll(/(\w+) = \$(\d+)/g)].map((match) => ({
        column: match[1] as string,
        index: Number(match[2]),
      }));
      const idIndex = Number(sql.match(/WHERE id = \$(\d+)/)?.[1]);
      const row = this.invoices.get(String(values[idIndex - 1]));
      if (!row) return { rows: [], rowCount: 0 };
      for (const set of sets) row[set.column] = values[set.index - 1];
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("SELECT * FROM invoices ORDER BY")) {
      const rows = [...this.invoices.values()]
        .sort((a, b) => Number(b.created_at) - Number(a.created_at) || String(b.id).localeCompare(String(a.id)))
        .slice(0, Number(values[0]));
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith("DELETE FROM invoices")) {
      let removed = 0;
      for (const [id, row] of this.invoices) {
        const unpaid = row.status === "challenged" || row.status === "proof_received";
        if (unpaid && Number(row.created_at) < Number(values[0])) {
          this.invoices.delete(id);
          removed += 1;
        }
      }
      return { rows: [], rowCount: removed };
    }
    if (sql.startsWith("SELECT COUNT(*) AS n FROM invoices")) {
      const n = [...this.invoices.values()].filter((row) => Number(row.created_at) >= Number(values[0])).length;
      return { rows: [{ n: String(n) }], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO demo_runs")) {
      this.demoRuns.push({ at: values[0], invoice_id: values[1], status: values[2], error: values[3] });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("SELECT COUNT(*) AS n FROM demo_runs")) {
      const n = this.demoRuns.filter((row) => Number(row.at) >= Number(values[0]) && row.status !== "running").length;
      return { rows: [{ n }], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO demo_ip_runs")) {
      this.demoIpRuns.push({ ip_hash: values[0], at: values[1] });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("SELECT COUNT(*) AS n FROM demo_ip_runs")) {
      const n = this.demoIpRuns.filter((row) => row.ip_hash === values[0] && Number(row.at) >= Number(values[1])).length;
      return { rows: [{ n }], rowCount: 1 };
    }
    if (sql.startsWith("SELECT value FROM kv")) {
      const value = this.kv.get(String(values[0]));
      return { rows: value === undefined ? [] : [{ value }], rowCount: value === undefined ? 0 : 1 };
    }
    if (sql.startsWith("INSERT INTO kv")) {
      this.kv.set(String(values[0]), String(values[1]));
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO db_locks")) {
      const [name, token, expiresAt, now] = values;
      const current = this.locks.get(String(name));
      if (current && current.expires_at > Number(now)) return { rows: [], rowCount: 0 };
      this.locks.set(String(name), { name: String(name), token: String(token), expires_at: Number(expiresAt) });
      return { rows: [{ name }], rowCount: 1 };
    }
    if (sql.startsWith("DELETE FROM db_locks")) {
      const current = this.locks.get(String(values[0]));
      if (current && current.token === values[1]) {
        this.locks.delete(String(values[0]));
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith("SELECT 1 AS held FROM db_locks")) {
      const current = this.locks.get(String(values[0]));
      const held = Boolean(current && current.expires_at > Number(values[1]));
      return { rows: held ? [{ held: 1 }] : [], rowCount: held ? 1 : 0 };
    }
    throw new Error(`Unexpected query: ${sql}`);
  }

  async end(): Promise<void> {
    this.ended = true;
  }
}

const INVOICE: Invoice = {
  id: "0x" + "11".repeat(32),
  resource: "/api/premium/asset-report",
  seller: "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26",
  price6: "250000",
  price7: "2500000",
  status: "challenged",
  createdAt: 1_800_000_000,
  proofAt: null,
  paidAt: null,
  servedAt: null,
  baseTx: null,
  lzGuid: null,
  stellarTx: null,
  servedPayload: null,
};

function setup(): { pool: FakePool; db: PostgresInvoiceDatabase } {
  const pool = new FakePool();
  return { pool, db: createPostgresInvoiceDatabase(pool as unknown as Pool) };
}

describe("Postgres invoice store", () => {
  it("creates all tables lazily and only once", async () => {
    expect(POSTGRES_SCHEMA).toContain("CREATE TABLE IF NOT EXISTS invoices");
    expect(POSTGRES_SCHEMA).toContain("CREATE TABLE IF NOT EXISTS demo_runs");
    expect(POSTGRES_SCHEMA).toContain("CREATE TABLE IF NOT EXISTS kv");
    expect(POSTGRES_SCHEMA).toContain("CREATE TABLE IF NOT EXISTS demo_ip_runs");
    expect(POSTGRES_SCHEMA).toContain("CREATE TABLE IF NOT EXISTS db_locks");
    expect(POSTGRES_SCHEMA).toContain("token TEXT NOT NULL");
    expect(POSTGRES_SCHEMA).toContain("expires_at BIGINT NOT NULL");

    const { pool, db } = setup();
    expect(pool.schemaQueries).toBe(0);
    await db.kvSet("a", "1");
    expect(pool.schemaQueries).toBe(1);
    await db.kvGet("a");
    expect(pool.schemaQueries).toBe(1);
    await db.close();
    expect(pool.ended).toBe(true);
  });

  it("skips schema creation when all tables and indexes already exist", async () => {
    const { pool, db } = setup();
    pool.schemaExists = true;
    await db.kvSet("a", "1");
    expect(pool.schemaQueries).toBe(0);
    expect(pool.queries.some((query) => query.text.startsWith("SELECT to_regclass('invoices')"))).toBe(true);
    await db.close();
  });

  it("stores, reads, updates, lists, counts and prunes invoices", async () => {
    const { pool, db } = setup();
    await db.createInvoice(INVOICE);
    await db.createInvoice({
      ...INVOICE,
      id: "0x" + "22".repeat(32),
      status: "served",
      createdAt: 1_800_000_100,
      servedPayload: "{\"ok\":true}",
    });

    const first = await db.getInvoice(INVOICE.id);
    expect(first).toEqual(INVOICE);
    await db.updateInvoice(INVOICE.id, {
      status: "served",
      servedAt: 1_800_000_200,
      stellarTx: "aa".repeat(32),
    });
    expect(await db.getInvoice(INVOICE.id)).toMatchObject({
      status: "served",
      servedAt: 1_800_000_200,
      stellarTx: "aa".repeat(32),
    });
    await expect(db.updateInvoice(INVOICE.id, { status: "bogus" as Invoice["status"] })).rejects.toThrow(/Invalid invoice status/);
    await expect(db.createInvoice({ ...INVOICE, id: "0xbad", status: "bogus" as Invoice["status"] })).rejects.toThrow(/Invalid invoice status/);

    expect((await db.listInvoices(10)).map((row) => row.id)).toEqual(["0x" + "22".repeat(32), INVOICE.id]);
    expect(await db.countInvoicesSince(1_800_000_050)).toBe(1);

    const unpaidOld = { ...INVOICE, id: "0x" + "33".repeat(32), createdAt: 1_700_000_000 };
    await db.createInvoice(unpaidOld);
    expect(await db.countInvoicesSince(0)).toBe(3);
    expect(await db.pruneUnpaidInvoices(1_800_000_000)).toBe(1);
    expect(await db.getInvoice(unpaidOld.id)).toBeUndefined();
    expect(pool.queries.some((query) => query.text.includes("status IN ('challenged','proof_received')"))).toBe(true);
    await db.close();
  });

  it("stores demo runs, per-client runs and kv values", async () => {
    const { db } = setup();
    await db.insertDemoRun({ at: 100, status: "running" });
    await db.insertDemoRun({ at: 101, invoiceId: INVOICE.id, status: "ok" });
    await db.insertDemoRun({ at: 102, status: "pending", error: "delayed" });
    expect(await db.countDemoRunsSince(0)).toBe(2);
    expect(await db.countDemoRunsSince(102)).toBe(1);

    await db.insertDemoIpRun("hash-a", 100);
    await db.insertDemoIpRun("hash-a", 105);
    await db.insertDemoIpRun("hash-b", 105);
    expect(await db.countDemoIpRunsSince("hash-a", 101)).toBe(1);
    expect(await db.countDemoIpRunsSince("hash-b", 101)).toBe(1);

    expect(await db.kvGet("missing")).toBeUndefined();
    await db.kvSet("k", "v1");
    await db.kvSet("k", "v2");
    expect(await db.kvGet("k")).toBe("v2");
    await db.close();
  });

  it("uses a shared lease with expiry and token-checked release", async () => {
    const { db } = setup();
    const first = await db.acquireLock("demo_run", { now: 1_000, ttlSeconds: 60 });
    expect(first).not.toBeNull();
    expect(first?.expiresAt).toBe(1_060);
    expect(await db.isLockHeld("demo_run", 1_000)).toBe(true);
    expect(await db.acquireLock("demo_run", { now: 1_000, ttlSeconds: 60 })).toBeNull();

    await first?.release();
    expect(await db.isLockHeld("demo_run", 1_000)).toBe(false);

    const second = await db.acquireLock("demo_run", { now: 1_050, ttlSeconds: 10 });
    expect(second?.expiresAt).toBe(1_060);
    const third = await db.acquireLock("demo_run", { now: 1_060, ttlSeconds: 10 });
    expect(third).not.toBeNull();
    expect(third?.expiresAt).toBe(1_070);

    // The second holder's release must not remove the third holder's lease.
    await second?.release();
    expect(await db.isLockHeld("demo_run", 1_065)).toBe(true);
    expect(await db.acquireLock("demo_run", { now: 1_065, ttlSeconds: 10 })).toBeNull();
    await third?.release();
    expect(await db.isLockHeld("demo_run", 1_065)).toBe(false);
    await expect(db.acquireLock("", { now: 1_065 })).rejects.toThrow(/empty/i);
    await expect(db.acquireLock("x", { now: 1_065, ttlSeconds: -1 })).rejects.toThrow(/positive/i);
    await expect(db.acquireLock("x", { now: 1_065, ttlSeconds: Number.NaN })).rejects.toThrow(/positive/i);
    await expect(db.acquireLock("x", { now: Number.NaN, ttlSeconds: 10 })).rejects.toThrow(/finite/i);
    await db.close();
  });

  it("rounds a positive fractional TTL up to one second", async () => {
    const { db } = setup();
    const lock = await db.acquireLock("fractional", { now: 2_000, ttlSeconds: 0.25 });
    expect(lock?.expiresAt).toBe(2_001);
    expect(await db.isLockHeld("fractional", 2_000)).toBe(true);
    expect(await db.acquireLock("fractional", { now: 2_000, ttlSeconds: 10 })).toBeNull();
    expect(await db.isLockHeld("fractional", 2_001)).toBe(false);
    const next = await db.acquireLock("fractional", { now: 2_001, ttlSeconds: 10 });
    expect(next).not.toBeNull();
    await lock?.release();
    expect(await db.isLockHeld("fractional", 2_001)).toBe(true);
    await next?.release();
    expect(await db.isLockHeld("fractional", 2_001)).toBe(false);
    await db.close();
  });

  it("rejects an empty connection string", () => {
    expect(() => openPostgresInvoiceDb("  ")).toThrow(/DATABASE_URL is empty/);
  });
});
