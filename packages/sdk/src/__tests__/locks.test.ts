import { describe, expect, it } from "vitest";
import { openInvoiceDb } from "../db.ts";

describe("SQLite database locks", () => {
  it("grants one lease at a time and releases it by token", async () => {
    const db = openInvoiceDb(":memory:");
    const first = await db.acquireLock("demo_run", { now: 1_000, ttlSeconds: 60 });
    expect(first).not.toBeNull();
    expect(first?.expiresAt).toBe(1_060);
    expect(await db.isLockHeld("demo_run", 1_000)).toBe(true);
    expect(await db.acquireLock("demo_run", { now: 1_000, ttlSeconds: 60 })).toBeNull();

    await first?.release();
    expect(await db.isLockHeld("demo_run", 1_000)).toBe(false);
    const second = await db.acquireLock("demo_run", { now: 1_000, ttlSeconds: 60 });
    expect(second).not.toBeNull();

    // A stale holder cannot release the new lease.
    await first?.release();
    expect(await db.isLockHeld("demo_run", 1_000)).toBe(true);
    await second?.release();
    expect(await db.isLockHeld("demo_run", 1_000)).toBe(false);
    await db.close();
  });

  it("lets a new holder take over an expired lease", async () => {
    const db = openInvoiceDb(":memory:");
    const stale = await db.acquireLock("background_retry", { now: 2_000, ttlSeconds: 30 });
    expect(stale?.expiresAt).toBe(2_030);
    expect(await db.isLockHeld("background_retry", 2_029)).toBe(true);
    expect(await db.isLockHeld("background_retry", 2_030)).toBe(false);
    expect(await db.acquireLock("background_retry", { now: 2_029, ttlSeconds: 30 })).toBeNull();

    const fresh = await db.acquireLock("background_retry", { now: 2_030, ttlSeconds: 30 });
    expect(fresh).not.toBeNull();
    expect(fresh?.expiresAt).toBe(2_060);
    expect(await db.isLockHeld("background_retry", 2_059)).toBe(true);
    expect(await db.isLockHeld("background_retry", 2_060)).toBe(false);

    await stale?.release();
    expect(await db.isLockHeld("background_retry", 2_059)).toBe(true);
    await db.close();
  });

  it("keeps independent lock names separate and validates options", async () => {
    const db = openInvoiceDb(":memory:");
    const demo = await db.acquireLock("demo_run", { now: 3_000 });
    const retry = await db.acquireLock("background_retry", { now: 3_000 });
    expect(demo).not.toBeNull();
    expect(retry).not.toBeNull();
    expect(await db.isLockHeld("other", 3_000)).toBe(false);
    await expect(db.acquireLock("", { now: 3_000 })).rejects.toThrow(/empty/i);
    await expect(db.acquireLock("x", { now: 3_000, ttlSeconds: 0 })).rejects.toThrow(/positive/i);
    await expect(db.acquireLock("x", { now: 3_000, ttlSeconds: Number.NaN })).rejects.toThrow(/positive/i);
    await expect(db.acquireLock("x", { now: Number.NaN, ttlSeconds: 10 })).rejects.toThrow(/finite/i);
    await db.close();
  });

  it("rounds a positive fractional TTL up to one second", async () => {
    const db = openInvoiceDb(":memory:");
    const lock = await db.acquireLock("fractional", { now: 4_000, ttlSeconds: 0.25 });
    expect(lock?.expiresAt).toBe(4_001);
    expect(await db.isLockHeld("fractional", 4_000)).toBe(true);
    expect(await db.acquireLock("fractional", { now: 4_000, ttlSeconds: 10 })).toBeNull();
    expect(await db.isLockHeld("fractional", 4_001)).toBe(false);
    const next = await db.acquireLock("fractional", { now: 4_001, ttlSeconds: 10 });
    expect(next).not.toBeNull();
    await lock?.release();
    expect(await db.isLockHeld("fractional", 4_001)).toBe(true);
    await next?.release();
    expect(await db.isLockHeld("fractional", 4_001)).toBe(false);
    await db.close();
  });
});
