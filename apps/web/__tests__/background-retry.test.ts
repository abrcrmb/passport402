import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface FakeInvoiceRow {
  id: string;
  resource: string;
  seller: string;
  price6: string;
  price7: string;
  status: string;
  createdAt: number;
  proofAt: number | null;
  paidAt: number | null;
  servedAt: number | null;
  baseTx: string | null;
  lzGuid: string | null;
  stellarTx: string | null;
  servedPayload: string | null;
}

interface RetryCall {
  invoiceId: string;
  baseUrl: string;
  waitForVerificationMs?: number;
  source?: string;
}

const state = vi.hoisted(() => ({
  invoices: [] as FakeInvoiceRow[],
  kv: new Map<string, string>(),
  calls: [] as RetryCall[],
  impl: null as ((input: RetryCall) => Promise<unknown>) | null,
  guard: { ok: true, reason: null as string | null, message: null as string | null },
  locks: new Map<string, { token: string; expiresAt: number }>(),
}));

const retryMock = vi.hoisted(() =>
  vi.fn(async (input: RetryCall) => {
    state.calls.push(input);
    if (state.impl) return state.impl(input);
    return retryResult({});
  }),
);

vi.mock("../lib/retry-delivery", () => ({
  retryInvoiceDelivery: retryMock,
}));

vi.mock("../lib/retry-guard", () => ({
  getRetryBudgetSnapshot: vi.fn(async () => state.guard),
}));

vi.mock("../lib/db", () => ({
  getInvoiceDb: () => ({
    listInvoices: async (limit = 20) => state.invoices.slice(0, limit),
    kvGet: async (key: string) => state.kv.get(key),
    kvSet: async (key: string, value: string) => {
      state.kv.set(key, value);
    },
    acquireLock: async (name: string, options: { ttlSeconds?: number; now?: number } = {}) => {
      const now = options.now ?? Math.floor(Date.now() / 1000);
      const existing = state.locks.get(name);
      if (existing && existing.expiresAt > now) return null;
      const token = `token-${state.locks.size}-${now}`;
      const expiresAt = now + (options.ttlSeconds ?? 300);
      state.locks.set(name, { token, expiresAt });
      return {
        name,
        token,
        expiresAt,
        release: async () => {
          if (state.locks.get(name)?.token === token) state.locks.delete(name);
        },
      };
    },
    isLockHeld: async (name: string, now = Math.floor(Date.now() / 1000)) => {
      const lock = state.locks.get(name);
      return Boolean(lock && lock.expiresAt > now);
    },
  }),
}));

import {
  BACKGROUND_RETRY_LOCK_NAME,
  BACKGROUND_RETRY_STATUS_KEY,
  readBackgroundRetryStatus,
  runBackgroundRetrySweep,
  stopBackgroundRetry,
} from "../lib/background-retry";

const NOW = 1_800_000_000;
const BASE_URL = "https://passport402.up.railway.app";
const SELLER = "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26";

function invoiceId(n: number): string {
  return `0x${n.toString(16).padStart(64, "0")}`;
}

function baseTx(n: number): string {
  return `0x${(n + 1000).toString(16).padStart(64, "a")}`;
}

function makeInvoice(n: number, overrides: Partial<FakeInvoiceRow> = {}): FakeInvoiceRow {
  return {
    id: invoiceId(n),
    resource: "/api/premium/asset-report",
    seller: SELLER,
    price6: "250000",
    price7: "2500000",
    status: "proof_received",
    createdAt: NOW - 120,
    proofAt: NOW - 60,
    paidAt: null,
    servedAt: null,
    baseTx: baseTx(n),
    lzGuid: null,
    stellarTx: null,
    servedPayload: null,
    ...overrides,
  };
}

function retryResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: false,
    delivered: false,
    served: false,
    alreadyDelivered: false,
    reason: "not_verified",
    message: "LayerZero DVNs have not verified this message yet.",
    ...overrides,
  };
}

function readState(id: string): Record<string, unknown> | null {
  const raw = state.kv.get(`bg_retry:${id}`);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
}

describe("background retry sweep", () => {
  beforeEach(() => {
    state.invoices.length = 0;
    state.kv.clear();
    state.calls.length = 0;
    state.impl = null;
    state.guard = { ok: true, reason: null, message: null };
    state.locks.clear();
    retryMock.mockClear();
    vi.stubEnv("PUBLIC_URL", BASE_URL);
    vi.stubEnv("STELLAR_RETRY_SECRET", "SVALID");
    vi.stubEnv("STELLAR_RETRY_KMS_KEY_ID", "");
    vi.stubEnv("BACKGROUND_RETRY", "1");
    stopBackgroundRetry();
  });

  afterEach(() => {
    stopBackgroundRetry();
    vi.unstubAllEnvs();
  });

  it("retries only recent proof_received invoices with a payment tx, capped per sweep", async () => {
    state.invoices = [
      makeInvoice(1, { id: "0xold", proofAt: NOW - 16 * 60 }),
      makeInvoice(2, { id: "0xchallenged", status: "challenged", proofAt: null }),
      makeInvoice(3, { id: "0xserved", status: "served" }),
      makeInvoice(4, { id: "0xnotx", baseTx: null }),
      makeInvoice(5, { proofAt: NOW - 90 }),
      makeInvoice(6, { proofAt: NOW - 30 }),
      makeInvoice(7, { proofAt: NOW - 10 }),
    ];

    const summary = await runBackgroundRetrySweep({ now: NOW });

    expect(summary).toMatchObject({
      ran: true,
      scanned: 7,
      candidates: 3,
      attempted: 2,
      served: 0,
    });
    expect(state.calls.map((call) => call.invoiceId)).toEqual([invoiceId(5), invoiceId(6)]);
    expect(state.calls[0]).toEqual({
      invoiceId: invoiceId(5),
      baseUrl: BASE_URL,
      waitForVerificationMs: 0,
      source: "background",
    });
    expect(summary.items.map((item) => item.outcome)).toEqual(["retry_later", "retry_later"]);
    expect(summary.items.map((item) => item.attempts)).toEqual([1, 1]);
  });

  it("serves an invoice and stops retrying it", async () => {
    state.invoices = [makeInvoice(1)];
    state.impl = async () =>
      retryResult({
        ok: true,
        delivered: true,
        served: true,
        reason: "delivered",
        message: "Payment settled on Stellar and the API served the report.",
      });

    const first = await runBackgroundRetrySweep({ now: NOW });
    expect(first).toMatchObject({ ran: true, attempted: 1, served: 1 });
    expect(first.items[0]).toMatchObject({
      invoiceId: invoiceId(1),
      outcome: "served",
      reason: "delivered",
      served: true,
      delivered: true,
      attempts: 1,
    });
    expect(readState(invoiceId(1))).toMatchObject({ attempts: 1, stoppedReason: "served" });

    const second = await runBackgroundRetrySweep({ now: NOW + 300 });
    expect(second).toMatchObject({ ran: true, candidates: 0, attempted: 0 });
    expect(state.calls).toHaveLength(1);
  });

  it("stops an invoice after the attempt cap", async () => {
    state.invoices = [makeInvoice(1)];

    for (let i = 0; i < 5; i += 1) {
      const summary = await runBackgroundRetrySweep({ now: NOW + i * 60 });
      expect(summary.attempted).toBe(1);
    }
    expect(state.calls).toHaveLength(5);
    expect(readState(invoiceId(1))).toMatchObject({
      attempts: 5,
      stoppedReason: "max_attempts:not_verified",
    });

    const after = await runBackgroundRetrySweep({ now: NOW + 60 * 10 });
    expect(after).toMatchObject({ candidates: 0, attempted: 0 });
    expect(state.calls).toHaveLength(5);
  });

  it("waits for the minimum spacing between attempts", async () => {
    state.invoices = [makeInvoice(1)];

    await runBackgroundRetrySweep({ now: NOW });
    expect(state.calls).toHaveLength(1);

    const tooSoon = await runBackgroundRetrySweep({ now: NOW + 10 });
    expect(tooSoon).toMatchObject({ candidates: 0, attempted: 0 });
    expect(state.calls).toHaveLength(1);

    const later = await runBackgroundRetrySweep({ now: NOW + 60 });
    expect(later.attempted).toBe(1);
    expect(state.calls).toHaveLength(2);
  });

  it("stops on invalid, unpaid, missing and not-configured results", async () => {
    const reasons = ["invalid", "not_paid", "not_found", "not_configured"] as const;
    state.invoices = reasons.map((_, index) => makeInvoice(index + 1));
    state.impl = async (input) => {
      const index = state.calls.length - 1;
      return retryResult({ reason: reasons[index], message: `stop: ${reasons[index]}` });
    };

    const first = await runBackgroundRetrySweep({ now: NOW, maxPerSweep: 10 });
    expect(first.attempted).toBe(4);
    expect(first.items.map((item) => item.outcome)).toEqual(["stopped", "stopped", "stopped", "stopped"]);
    expect(first.items.map((item) => item.reason)).toEqual(reasons);
    for (const reason of reasons) {
      const row = state.invoices[reasons.indexOf(reason)];
      expect(readState(row.id)).toMatchObject({ attempts: 1, stoppedReason: reason });
    }

    const second = await runBackgroundRetrySweep({ now: NOW + 300, maxPerSweep: 10 });
    expect(second).toMatchObject({ candidates: 0, attempted: 0 });
    expect(state.calls).toHaveLength(4);
  });

  it("skips a sweep while another sweep is running", async () => {
    state.invoices = [makeInvoice(1)];
    const gate: { release: (() => void) | null } = { release: null };
    state.impl = async () => {
      await new Promise<void>((done) => {
        gate.release = done;
      });
      return retryResult({ ok: true, delivered: true, served: true, reason: "delivered" });
    };

    const first = runBackgroundRetrySweep({ now: NOW });
    await vi.waitFor(() => expect(gate.release).not.toBeNull());
    const second = await runBackgroundRetrySweep({ now: NOW });
    expect(second).toEqual({
      ran: false,
      skipped: "running",
      scanned: 0,
      candidates: 0,
      attempted: 0,
      served: 0,
      items: [],
    });
    gate.release?.();
    const done = await first;
    expect(done).toMatchObject({ ran: true, attempted: 1, served: 1 });
    expect(state.calls).toHaveLength(1);
    expect(state.locks.has(BACKGROUND_RETRY_LOCK_NAME)).toBe(false);
  });

  it("records a running skip shape without touching invoices when the lease is held", async () => {
    state.locks.set(BACKGROUND_RETRY_LOCK_NAME, { token: "other-instance", expiresAt: NOW + 60 });
    state.invoices = [makeInvoice(1)];

    const summary = await runBackgroundRetrySweep({ now: NOW });
    expect(summary).toEqual({
      ran: false,
      skipped: "running",
      scanned: 0,
      candidates: 0,
      attempted: 0,
      served: 0,
      items: [],
    });
    expect(state.calls).toHaveLength(0);
    expect(state.locks.get(BACKGROUND_RETRY_LOCK_NAME)?.token).toBe("other-instance");
  });

  it("continues to the next invoice when one retry throws", async () => {
    state.invoices = [makeInvoice(1), makeInvoice(2)];
    state.impl = async (input) => {
      if (input.invoiceId === invoiceId(1)) throw new Error("RPC is down");
      return retryResult({ ok: true, delivered: true, served: true, reason: "delivered" });
    };

    const summary = await runBackgroundRetrySweep({ now: NOW });
    expect(summary).toMatchObject({ attempted: 2, served: 1 });
    expect(summary.items[0]).toMatchObject({
      invoiceId: invoiceId(1),
      outcome: "retry_later",
      reason: "error",
      message: "RPC is down",
    });
    expect(state.locks.has(BACKGROUND_RETRY_LOCK_NAME)).toBe(false);
    expect(summary.items[1]).toMatchObject({
      invoiceId: invoiceId(2),
      outcome: "served",
      served: true,
    });
  });

  it("skips when the retry executor key is missing and records the skip", async () => {
    state.invoices = [makeInvoice(1)];
    vi.stubEnv("STELLAR_RETRY_SECRET", "");

    const summary = await runBackgroundRetrySweep({ now: NOW });
    expect(summary).toMatchObject({ ran: false, skipped: "not_configured", attempted: 0 });
    expect(state.calls).toHaveLength(0);
    const lastSweep = (await readBackgroundRetryStatus()).lastSweep;
    expect(lastSweep).toMatchObject({ ran: false, skipped: "not_configured", attempted: 0 });
    expect(lastSweep?.message).toContain("STELLAR_RETRY_SECRET");
  });

  it("skips the whole sweep when the spend guard blocks retries", async () => {
    state.invoices = [makeInvoice(1), makeInvoice(2)];
    state.guard = {
      ok: false,
      reason: "daily_attempts",
      message: "Daily retry attempt limit reached (20 attempts). Try again after 00:00 UTC.",
    };

    const summary = await runBackgroundRetrySweep({ now: NOW });
    expect(summary).toMatchObject({ ran: false, skipped: "budget", attempted: 0 });
    expect(state.calls).toHaveLength(0);
    const lastSweep = (await readBackgroundRetryStatus()).lastSweep;
    expect(lastSweep).toMatchObject({
      ran: false,
      skipped: "budget",
      message: "Daily retry attempt limit reached (20 attempts). Try again after 00:00 UTC.",
    });
  });

  it("records the last sweep status for the health and operator views", async () => {
    state.invoices = [makeInvoice(1), makeInvoice(2), makeInvoice(3)];
    state.impl = async () =>
      retryResult({ ok: true, delivered: true, served: true, reason: "delivered" });

    await runBackgroundRetrySweep({ now: NOW });

    const status = await readBackgroundRetryStatus();
    expect(status).toMatchObject({
      enabled: true,
      configured: true,
      maxAttempts: 5,
      maxPerSweep: 2,
      windowSeconds: 900,
      minSpacingSeconds: 45,
    });
    expect(status.lastSweep).toMatchObject({
      at: NOW,
      atIso: new Date(NOW * 1000).toISOString(),
      ran: true,
      skipped: null,
      scanned: 3,
      candidates: 3,
      attempted: 2,
      served: 2,
    });
    expect(status.lastSweep?.items).toHaveLength(2);
    expect(state.kv.get(BACKGROUND_RETRY_STATUS_KEY)).toBeTruthy();
  });

  it("skips when background retry is disabled", async () => {
    state.invoices = [makeInvoice(1)];
    vi.stubEnv("BACKGROUND_RETRY", "0");

    const summary = await runBackgroundRetrySweep({ now: NOW });
    expect(summary).toMatchObject({ ran: false, skipped: "disabled", attempted: 0 });
    expect(state.calls).toHaveLength(0);
  });

  it("uses a loopback base URL when PUBLIC_URL is empty", async () => {
    state.invoices = [makeInvoice(1)];
    vi.stubEnv("PUBLIC_URL", "");
    vi.stubEnv("PORT", "3000");

    await runBackgroundRetrySweep({ now: NOW });
    expect(state.calls[0]?.baseUrl).toBe("http://127.0.0.1:3000");
  });
});
