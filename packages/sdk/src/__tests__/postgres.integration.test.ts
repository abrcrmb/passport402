/**
 * Real Postgres integration tests for the shared invoice store and lease locks.
 *
 * Run locally with:
 *   TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/passport_test npm run test:postgres
 *
 * When TEST_DATABASE_URL is not set, this file is skipped. The normal `npm test`
 * keeps running the SQLite and fake-pool tests as the local fallback.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { openPostgresInvoiceDb, type PostgresInvoiceDatabase } from "../postgres.ts";
import type { Invoice } from "../types.ts";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim() ?? "";
const SCHEMA = `passport_test_${process.pid}_${randomBytes(4).toString("hex")}`;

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

let adminPool: Pool | undefined;
let dbA: PostgresInvoiceDatabase | undefined;
let dbB: PostgresInvoiceDatabase | undefined;

function admin(): Pool {
  if (!adminPool) throw new Error("Postgres admin pool is not ready.");
  return adminPool;
}

function storeA(): PostgresInvoiceDatabase {
  if (!dbA) throw new Error("Postgres store A is not ready.");
  return dbA;
}

function storeB(): PostgresInvoiceDatabase {
  if (!dbB) throw new Error("Postgres store B is not ready.");
  return dbB;
}

function scopedUrl(baseUrl: string, schema: string): string {
  const url = new URL(baseUrl);
  url.searchParams.set("options", `-c search_path=${schema}`);
  return url.toString();
}

describe.skipIf(!TEST_DATABASE_URL)("Postgres integration", () => {
  beforeAll(async () => {
    if (!TEST_DATABASE_URL) throw new Error("TEST_DATABASE_URL is required.");
    adminPool = new Pool({ connectionString: TEST_DATABASE_URL, max: 1 });
    await adminPool.query(`CREATE SCHEMA ${SCHEMA}`);
    const url = scopedUrl(TEST_DATABASE_URL, SCHEMA);
    // Two stores with separate pools act like two hosted app instances.
    dbA = openPostgresInvoiceDb(url, { max: 2 });
    dbB = openPostgresInvoiceDb(url, { max: 2 });
    await dbA.kvGet("__init__");
  });

  beforeEach(async () => {
    await admin().query(
      `TRUNCATE TABLE ${SCHEMA}.invoices, ${SCHEMA}.demo_runs, ${SCHEMA}.demo_ip_runs, ${SCHEMA}.kv, ${SCHEMA}.db_locks`,
    );
  });

  afterAll(async () => {
    await Promise.allSettled([dbA?.close(), dbB?.close()]);
    if (adminPool) {
      await adminPool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => undefined);
      await adminPool.end().catch(() => undefined);
    }
  });

  it("creates all tables in the isolated schema", async () => {
    const result = await admin().query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name",
      [SCHEMA],
    );
    expect(result.rows.map((row) => row.table_name)).toEqual([
      "db_locks",
      "demo_ip_runs",
      "demo_runs",
      "invoices",
      "kv",
    ]);
  });

  it("stores, updates, lists, counts and prunes invoices across two stores", async () => {
    await storeA().createInvoice(INVOICE);
    const secondId = "0x" + "22".repeat(32);
    await storeA().createInvoice({
      ...INVOICE,
      id: secondId,
      status: "served",
      createdAt: 1_800_000_100,
      servedPayload: "{\"ok\":true}",
    });

    expect(await storeA().getInvoice(INVOICE.id)).toEqual(INVOICE);
    await storeA().updateInvoice(INVOICE.id, {
      status: "served",
      proofAt: 1_800_000_010,
      paidAt: 1_800_000_020,
      servedAt: 1_800_000_200,
      baseTx: "0x" + "ab".repeat(32),
      lzGuid: "0x" + "cd".repeat(32),
      stellarTx: "aa".repeat(32),
      servedPayload: "{\"report\":1}",
    });
    expect(await storeB().getInvoice(INVOICE.id)).toMatchObject({
      status: "served",
      proofAt: 1_800_000_010,
      paidAt: 1_800_000_020,
      servedAt: 1_800_000_200,
      baseTx: "0x" + "ab".repeat(32),
      lzGuid: "0x" + "cd".repeat(32),
      stellarTx: "aa".repeat(32),
      servedPayload: "{\"report\":1}",
    });
    await expect(
      storeA().updateInvoice(INVOICE.id, { status: "bogus" as Invoice["status"] }),
    ).rejects.toThrow(/Invalid invoice status/);
    await expect(
      storeA().createInvoice({ ...INVOICE, id: "0xbad", status: "bogus" as Invoice["status"] }),
    ).rejects.toThrow(/Invalid invoice status/);

    expect((await storeB().listInvoices(10)).map((row) => row.id)).toEqual([secondId, INVOICE.id]);
    expect(await storeB().countInvoicesSince(1_800_000_050)).toBe(1);

    const unpaidOld = { ...INVOICE, id: "0x" + "33".repeat(32), createdAt: 1_700_000_000 };
    await storeA().createInvoice(unpaidOld);
    expect(await storeB().countInvoicesSince(0)).toBe(3);
    expect(await storeA().pruneUnpaidInvoices(1_800_000_000)).toBe(1);
    expect(await storeB().getInvoice(unpaidOld.id)).toBeUndefined();
    expect(await storeB().getInvoice(secondId)).toBeDefined();
  });

  it("stores demo runs, per-client runs and kv values across two stores", async () => {
    await storeA().insertDemoRun({ at: 100, status: "running" });
    await storeA().insertDemoRun({ at: 101, invoiceId: INVOICE.id, status: "ok" });
    await storeA().insertDemoRun({ at: 102, status: "pending", error: "delayed" });
    expect(await storeB().countDemoRunsSince(0)).toBe(2);
    expect(await storeB().countDemoRunsSince(102)).toBe(1);

    await storeA().insertDemoIpRun("hash-a", 100);
    await storeA().insertDemoIpRun("hash-a", 105);
    await storeA().insertDemoIpRun("hash-b", 105);
    expect(await storeB().countDemoIpRunsSince("hash-a", 101)).toBe(1);
    expect(await storeB().countDemoIpRunsSince("hash-b", 101)).toBe(1);

    expect(await storeB().kvGet("missing")).toBeUndefined();
    await storeA().kvSet("k", "v1");
    await storeB().kvSet("k", "v2");
    expect(await storeA().kvGet("k")).toBe("v2");
  });

  it("shares leases across two stores and releases only the owning token", async () => {
    const first = await storeA().acquireLock("demo_run", { now: 1_000, ttlSeconds: 60 });
    expect(first).not.toBeNull();
    expect(first?.expiresAt).toBe(1_060);
    expect(await storeB().isLockHeld("demo_run", 1_000)).toBe(true);
    expect(await storeB().acquireLock("demo_run", { now: 1_000, ttlSeconds: 60 })).toBeNull();

    await first?.release();
    expect(await storeB().isLockHeld("demo_run", 1_000)).toBe(false);

    const second = await storeB().acquireLock("demo_run", { now: 1_050, ttlSeconds: 10 });
    expect(second?.expiresAt).toBe(1_060);
    const third = await storeA().acquireLock("demo_run", { now: 1_060, ttlSeconds: 10 });
    expect(third).not.toBeNull();
    expect(third?.expiresAt).toBe(1_070);

    // The old holder must not remove the new holder's lease.
    await second?.release();
    expect(await storeA().isLockHeld("demo_run", 1_065)).toBe(true);
    expect(await storeB().acquireLock("demo_run", { now: 1_065, ttlSeconds: 10 })).toBeNull();
    await third?.release();
    expect(await storeB().isLockHeld("demo_run", 1_065)).toBe(false);
  });

  it("takes over an expired lease and ignores a stale release", async () => {
    const stale = await storeA().acquireLock("background_retry", { now: 2_000, ttlSeconds: 30 });
    expect(stale?.expiresAt).toBe(2_030);
    expect(await storeB().isLockHeld("background_retry", 2_029)).toBe(true);
    expect(await storeB().isLockHeld("background_retry", 2_030)).toBe(false);
    expect(await storeB().acquireLock("background_retry", { now: 2_029, ttlSeconds: 30 })).toBeNull();

    const fresh = await storeB().acquireLock("background_retry", { now: 2_030, ttlSeconds: 30 });
    expect(fresh).not.toBeNull();
    expect(fresh?.expiresAt).toBe(2_060);
    expect(await storeA().isLockHeld("background_retry", 2_059)).toBe(true);
    expect(await storeA().isLockHeld("background_retry", 2_060)).toBe(false);

    await stale?.release();
    expect(await storeA().isLockHeld("background_retry", 2_059)).toBe(true);
    await fresh?.release();
    expect(await storeA().isLockHeld("background_retry", 2_059)).toBe(false);
  });

  it("rounds a positive fractional TTL up to one second", async () => {
    const lock = await storeA().acquireLock("fractional", { now: 3_000, ttlSeconds: 0.25 });
    expect(lock?.expiresAt).toBe(3_001);
    expect(await storeB().isLockHeld("fractional", 3_000)).toBe(true);
    expect(await storeB().acquireLock("fractional", { now: 3_000, ttlSeconds: 10 })).toBeNull();
    expect(await storeB().isLockHeld("fractional", 3_001)).toBe(false);

    const next = await storeB().acquireLock("fractional", { now: 3_001, ttlSeconds: 10 });
    expect(next).not.toBeNull();
    await lock?.release();
    expect(await storeA().isLockHeld("fractional", 3_001)).toBe(true);
    await next?.release();
    expect(await storeA().isLockHeld("fractional", 3_001)).toBe(false);
  });

  it("lets only one of two concurrent acquirers win a lease", async () => {
    const [first, second] = await Promise.all([
      storeA().acquireLock("race", { now: 4_000, ttlSeconds: 30 }),
      storeB().acquireLock("race", { now: 4_000, ttlSeconds: 30 }),
    ]);
    const winners = [first, second].filter((lock) => lock !== null);
    expect(winners).toHaveLength(1);
    expect(await storeA().isLockHeld("race", 4_000)).toBe(true);

    await winners[0]?.release();
    expect(await storeB().isLockHeld("race", 4_000)).toBe(false);
  });
});
