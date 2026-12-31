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

const state = vi.hoisted(() => ({
  invoices: [] as FakeInvoiceRow[],
  kv: new Map<string, string>(),
  locks: new Map<string, { token: string; expiresAt: number }>(),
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
  MISSED_FILL_STATUS_KEY,
  readMissedFillStatus,
  runMissedFillCheck,
  sendMissedFillTestAlert,
  startMissedFillMonitor,
  stopMissedFillMonitor,
} from "../lib/missed-fill-monitor";

const NOW = 1_800_000_000;
const WEBHOOK = "https://hooks.example.test/services/secret-token";
const PUBLIC_URL = "https://passport402.up.railway.app";
const SELLER = "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26";

function invoiceId(n: number): string {
  return `0x${n.toString(16).padStart(64, "0")}`;
}

function makeInvoice(n: number, overrides: Partial<FakeInvoiceRow> = {}): FakeInvoiceRow {
  return {
    id: invoiceId(n),
    resource: "/api/premium/asset-report",
    seller: SELLER,
    price6: "250000",
    price7: "2500000",
    status: "proof_received",
    createdAt: NOW - 1_200,
    proofAt: NOW - 1_000,
    paidAt: null,
    servedAt: null,
    baseTx: `0x${(n + 1000).toString(16).padStart(64, "a")}`,
    lzGuid: null,
    stellarTx: null,
    servedPayload: null,
    ...overrides,
  };
}

describe("missed-fill monitor", () => {
  beforeEach(() => {
    state.invoices.length = 0;
    state.kv.clear();
    state.locks.clear();
    vi.stubEnv("MISSED_FILL_WEBHOOK_URL", WEBHOOK);
    vi.stubEnv("MISSED_FILL_WEBHOOK_AUTH", "");
    vi.stubEnv("PUBLIC_URL", PUBLIC_URL);
    vi.stubEnv("MISSED_FILL_AGE_SECONDS", "");
    vi.stubEnv("MISSED_FILL_INTERVAL_MS", "");
    stopMissedFillMonitor();
  });

  afterEach(() => {
    stopMissedFillMonitor();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("is disabled when the webhook URL is blank and sends nothing", async () => {
    vi.stubEnv("MISSED_FILL_WEBHOOK_URL", "   ");
    state.invoices = [makeInvoice(1)];
    const fetchImpl = vi.fn();

    const summary = await runMissedFillCheck({ now: NOW, fetchImpl });

    expect(summary).toMatchObject({ ran: false, skipped: "disabled", alerted: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect((await readMissedFillStatus()).enabled).toBe(false);
  });

  it("posts old proof_received invoices to the webhook once", async () => {
    state.invoices = [
      makeInvoice(1, { proofAt: NOW - 1_000 }),
      makeInvoice(2, { proofAt: NOW - 100 }),
      makeInvoice(3, { status: "served" }),
      makeInvoice(4, { status: "challenged", proofAt: null }),
      makeInvoice(5, { status: "proof_received", proofAt: NOW - 1_200 }),
    ];
    const fetchImpl = vi.fn(async () => new Response("ok", { status: 200 }));

    const first = await runMissedFillCheck({ now: NOW, fetchImpl });

    expect(first).toMatchObject({ ran: true, scanned: 5, missed: 2, alerted: 2, message: null });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(WEBHOOK);
    expect(init.method).toBe("POST");
    const payload = JSON.parse(String(init.body)) as {
      event: string;
      count: number;
      missedFills: { invoiceId: string; receiptUrl: string }[];
      text: string;
    };
    expect(payload.event).toBe("missed_fill");
    expect(payload.count).toBe(2);
    expect(payload.missedFills.map((item) => item.invoiceId)).toEqual([invoiceId(5), invoiceId(1)]);
    expect(payload.missedFills[0]?.receiptUrl).toBe(`${PUBLIC_URL}/receipt/${invoiceId(5)}`);
    expect(payload.text).toContain(invoiceId(1));

    const second = await runMissedFillCheck({ now: NOW + 60, fetchImpl });
    expect(second).toMatchObject({ ran: true, missed: 2, alerted: 0, message: null });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    const status = await readMissedFillStatus();
    expect(status.enabled).toBe(true);
    expect(status.lastRun).toMatchObject({ ran: true, missed: 2, alerted: 0 });
    expect(JSON.stringify(status)).not.toContain("secret-token");
  });

  it("retries the post on the next run when the webhook fails", async () => {
    state.invoices = [makeInvoice(1)];
    const failingFetch = vi.fn(async () => new Response("nope", { status: 503 }));
    const okFetch = vi.fn(async () => new Response(null, { status: 204 }));

    const failed = await runMissedFillCheck({ now: NOW, fetchImpl: failingFetch });
    expect(failed).toMatchObject({ ran: true, missed: 1, alerted: 0 });
    expect(failed.message).toContain("HTTP 503");

    const retried = await runMissedFillCheck({ now: NOW + 60, fetchImpl: okFetch });
    expect(retried).toMatchObject({ ran: true, missed: 1, alerted: 1, message: null });
    expect(okFetch).toHaveBeenCalledTimes(1);
  });

  it("rejects a webhook URL that is not http or https", async () => {
    vi.stubEnv("MISSED_FILL_WEBHOOK_URL", "ftp://hooks.example.test/secret-token");
    state.invoices = [makeInvoice(1)];
    const fetchImpl = vi.fn();

    const summary = await runMissedFillCheck({ now: NOW, fetchImpl });

    expect(summary).toMatchObject({ ran: false, skipped: "invalid_config", alerted: 0 });
    expect(summary.message).not.toContain("secret-token");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(state.kv.get(MISSED_FILL_STATUS_KEY)).toContain("invalid_config");
  });

  it("sends one test alert without reading or writing invoices or status", async () => {
    state.invoices = [makeInvoice(1)];
    const fetchImpl = vi.fn(async () => new Response("ok", { status: 200 }));

    const result = await sendMissedFillTestAlert({ now: NOW, fetchImpl });

    expect(result).toEqual({ ran: true, event: "missed_fill_test", message: null });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(WEBHOOK);
    expect(init.method).toBe("POST");
    const payload = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(payload).toMatchObject({
      event: "missed_fill_test",
      test: true,
      count: 0,
      missedFills: [],
    });
    expect(payload.text).toContain("test missed-fill alert");
    expect(state.kv.size).toBe(0);
    expect(state.locks.size).toBe(0);
  });

  it("sends the configured webhook authorization header and never exposes it", async () => {
    vi.stubEnv("MISSED_FILL_WEBHOOK_AUTH", "Bearer monitor-secret-token");
    state.invoices = [makeInvoice(1)];
    const fetchImpl = vi.fn(async () => new Response("ok", { status: 200 }));

    const summary = await runMissedFillCheck({ now: NOW, fetchImpl });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(WEBHOOK);
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer monitor-secret-token");
    expect(summary).toMatchObject({ ran: true, alerted: 1, message: null });

    fetchImpl.mockClear();
    const testAlert = await sendMissedFillTestAlert({ now: NOW, fetchImpl });
    expect(testAlert).toEqual({ ran: true, event: "missed_fill_test", message: null });
    const [, testInit] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect((testInit.headers as Record<string, string>).authorization).toBe(
      "Bearer monitor-secret-token",
    );
    const status = await readMissedFillStatus();
    expect(JSON.stringify(status)).not.toContain("monitor-secret-token");
  });

  it("reports a failed test alert without throwing or leaking the URL", async () => {
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 503 }));

    const failed = await sendMissedFillTestAlert({ now: NOW, fetchImpl });
    expect(failed).toEqual({
      ran: true,
      event: "missed_fill_test",
      message: "Webhook returned HTTP 503.",
    });
    expect(state.kv.size).toBe(0);

    vi.stubEnv("MISSED_FILL_WEBHOOK_URL", "ftp://hooks.example.test/secret-token");
    const invalid = await sendMissedFillTestAlert({ now: NOW, fetchImpl });
    expect(invalid).toMatchObject({ ran: false, skipped: "invalid_config", event: null });
    expect(invalid.message).not.toContain("secret-token");
  });

  it("is disabled for a test alert when the webhook URL is blank", async () => {
    vi.stubEnv("MISSED_FILL_WEBHOOK_URL", "");
    const fetchImpl = vi.fn();

    const result = await sendMissedFillTestAlert({ now: NOW, fetchImpl });

    expect(result).toMatchObject({ ran: false, skipped: "disabled", event: null });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("runs on a timer and stops cleanly", async () => {
    vi.useFakeTimers();
    const check = vi.fn(async () => undefined);

    const stop = startMissedFillMonitor({ intervalMs: 30_000, initialDelayMs: 5_000, check });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(check).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(check).toHaveBeenCalledTimes(2);
  });
});
