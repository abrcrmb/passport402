import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const demoState = vi.hoisted(() => {
  class PassportTimeoutError extends Error {
    readonly invoiceId?: string;
    readonly baseTx?: string;

    constructor(message: string, info: { invoiceId?: string; baseTx?: string } = {}) {
      super(message);
      this.name = "PassportTimeoutError";
      this.invoiceId = info.invoiceId;
      this.baseTx = info.baseTx;
    }
  }
  return {
    PassportTimeoutError,
    runs: [] as { at: number; invoiceId?: string | null; status: string; error?: string | null }[],
    kv: new Map<string, string>(),
    locks: new Map<string, { token: string; expiresAt: number }>(),
    lockAcquires: 0,
    lockReleases: 0,
  };
});

const runDemoCall = vi.hoisted(() => vi.fn());
const retryMock = vi.hoisted(() => vi.fn());

vi.mock("../lib/demo-agent", () => {
  const resources = {
    "asset-report": "/api/premium/asset-report",
    "account-summary": "/api/premium/account-summary",
    "latest-ledger": "/api/premium/latest-ledger",
  } as const;
  return {
    DEMO_RESOURCES: resources,
    isDemoResource: (value: unknown) =>
      typeof value === "string" && Object.prototype.hasOwnProperty.call(resources, value),
    PassportTimeoutError: demoState.PassportTimeoutError,
    runDemoCall,
  };
});

vi.mock("../lib/retry-delivery", () => ({
  retryInvoiceDelivery: retryMock,
}));

vi.mock("../lib/chain", () => ({
  getDeployment: () => ({ demo: { price7: "2500000" } }),
  getDemoAgent: () => ({ address: `0x${"aa".repeat(20)}`, privateKey: `0x${"bb".repeat(32)}` }),
  getHealth: async () => ({
    checks: { agentFundsOk: true, ethFloatOk: true },
    vault7: "100000000",
  }),
}));

vi.mock("../lib/db", () => ({
  getInvoiceDb: () => ({
    kvGet: async (key: string) => demoState.kv.get(key),
    kvSet: async (key: string, value: string) => {
      demoState.kv.set(key, value);
    },
    countDemoRunsSince: async () => 0,
    countDemoIpRunsSince: async () => 0,
    insertDemoRun: async (run: { at: number; invoiceId?: string | null; status: string; error?: string | null }) => {
      demoState.runs.push(run);
    },
    insertDemoIpRun: async () => {},
    acquireLock: async (name: string, options: { ttlSeconds?: number; now?: number } = {}) => {
      const now = options.now ?? Math.floor(Date.now() / 1000);
      const existing = demoState.locks.get(name);
      if (existing && existing.expiresAt > now) return null;
      demoState.lockAcquires += 1;
      const token = `lock-${demoState.lockAcquires}`;
      const expiresAt = now + (options.ttlSeconds ?? 300);
      demoState.locks.set(name, { token, expiresAt });
      return {
        name,
        token,
        expiresAt,
        release: async () => {
          if (demoState.locks.get(name)?.token === token) {
            demoState.locks.delete(name);
            demoState.lockReleases += 1;
          }
        },
      };
    },
    isLockHeld: async (name: string, now = Math.floor(Date.now() / 1000)) => {
      const lock = demoState.locks.get(name);
      return Boolean(lock && lock.expiresAt > now);
    },
  }),
}));

import { POST } from "../app/api/demo/run/route";
import { links } from "../lib/links";
import type { RetryDeliveryResult } from "../lib/retry-delivery";

const INVOICE_ID = `0x${"11".repeat(32)}`;
const BASE_TX = `0x${"22".repeat(32)}`;
const STELLAR_TX = "33".repeat(32);
const GUID = `0x${"44".repeat(32)}`;

function demoRequest(body?: unknown): Request {
  const headers: Record<string, string> = { host: "localhost:3000" };
  const init: RequestInit = { method: "POST", headers };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  return new Request("http://localhost:3000/api/demo/run", init);
}

function timeoutError(): Error {
  return new demoState.PassportTimeoutError(`Payment ${INVOICE_ID} not settled after 120 s.`, {
    invoiceId: INVOICE_ID,
    baseTx: BASE_TX,
  });
}

function retryResult(overrides: Partial<RetryDeliveryResult>): RetryDeliveryResult {
  return {
    ok: false,
    delivered: false,
    served: false,
    alreadyDelivered: false,
    reason: "not_verified",
    message: "LayerZero Scan has no payment message for this transaction yet.",
    invoiceId: INVOICE_ID,
    baseTx: BASE_TX,
    lzGuid: GUID,
    links: {
      receipt: links.receiptApi(INVOICE_ID),
      receiptPage: links.receiptPage(INVOICE_ID),
      base: links.arbTx(BASE_TX),
      lzScan: links.lzScan(BASE_TX),
    },
    ...overrides,
  };
}

describe("POST /api/demo/run timeout auto-retry", () => {
  beforeEach(() => {
    demoState.runs.length = 0;
    demoState.kv.clear();
    demoState.locks.clear();
    demoState.lockAcquires = 0;
    demoState.lockReleases = 0;
    runDemoCall.mockReset();
    retryMock.mockReset();
    vi.stubEnv("HOSTED_DEMO", "0");
    vi.stubEnv("PUBLIC_URL", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("serves the same invoice from the server retry after a timeout", async () => {
    runDemoCall.mockRejectedValue(timeoutError());
    retryMock.mockResolvedValue(
      retryResult({
        ok: true,
        delivered: true,
        served: true,
        reason: "delivered",
        message: "Payment settled on Stellar and the API served the report.",
        stellarTx: STELLAR_TX,
        body: { report: "served" },
        links: {
          base: links.arbTx(BASE_TX),
          lzScan: links.lzScan(BASE_TX),
          stellar: links.stellarTx(STELLAR_TX),
          receipt: links.receiptApi(INVOICE_ID),
          receiptPage: links.receiptPage(INVOICE_ID),
        },
      }),
    );

    const response = await POST(demoRequest());
    expect(response.status).toBe(200);
    expect(retryMock).toHaveBeenCalledWith({
      invoiceId: INVOICE_ID,
      baseUrl: "http://localhost:3000",
      waitForVerificationMs: 8_000,
      source: "demo",
    });
    expect(await response.json()).toEqual({
      ok: true,
      recovered: true,
      status: 200,
      resource: "/api/premium/asset-report",
      invoiceId: INVOICE_ID,
      baseTx: BASE_TX,
      stellarTx: STELLAR_TX,
      lzGuid: GUID,
      links: {
        base: links.arbTx(BASE_TX),
        lzScan: links.lzScan(BASE_TX),
        stellar: links.stellarTx(STELLAR_TX),
        receipt: links.receiptApi(INVOICE_ID),
        receiptPage: links.receiptPage(INVOICE_ID),
      },
      body: { report: "served" },
    });
    expect(demoState.runs.map((run) => run.status)).toEqual(["running", "ok"]);
    expect(demoState.runs[1]).toMatchObject({ invoiceId: INVOICE_ID, status: "ok" });
    expect(demoState.lockAcquires).toBe(1);
    expect(demoState.lockReleases).toBe(1);
    expect(demoState.locks.size).toBe(0);
  });

  it("returns a pending state with the retry message and links when delivery is still delayed", async () => {
    runDemoCall.mockRejectedValue(timeoutError());
    retryMock.mockResolvedValue(retryResult({}));

    const response = await POST(demoRequest());
    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const json = (await response.json()) as Record<string, unknown>;
    expect(json).toMatchObject({
      ok: false,
      pending: true,
      status: "pending",
      invoiceId: INVOICE_ID,
      baseTx: BASE_TX,
      retry: {
        reason: "not_verified",
        message: "LayerZero Scan has no payment message for this transaction yet.",
        delivered: false,
      },
      links: {
        receipt: links.receiptApi(INVOICE_ID),
        receiptPage: links.receiptPage(INVOICE_ID),
        base: links.arbTx(BASE_TX),
        lzScan: links.lzScan(BASE_TX),
      },
    });
    expect(json.error).toContain("Do not pay again");
    expect((json.links as Record<string, unknown>).stellar).toBeUndefined();
    expect(demoState.lockReleases).toBe(1);
    expect(demoState.runs.map((run) => run.status)).toEqual(["running", "pending"]);
    expect(demoState.runs[1]).toMatchObject({
      invoiceId: INVOICE_ID,
      status: "pending",
      error: "LayerZero Scan has no payment message for this transaction yet.",
    });
    expect(demoState.lockReleases).toBe(1);
  });

  it("reports delivered-but-not-served with the Stellar link so the user can retry serving", async () => {
    runDemoCall.mockRejectedValue(timeoutError());
    retryMock.mockResolvedValue(
      retryResult({
        ok: false,
        delivered: true,
        reason: "serve_failed",
        message: "Payment is settled on Stellar, but the API returned HTTP 502. Open the receipt and retry.",
        stellarTx: STELLAR_TX,
        links: {
          base: links.arbTx(BASE_TX),
          lzScan: links.lzScan(BASE_TX),
          stellar: links.stellarTx(STELLAR_TX),
          receipt: links.receiptApi(INVOICE_ID),
          receiptPage: links.receiptPage(INVOICE_ID),
        },
      }),
    );

    const response = await POST(demoRequest());
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({
      ok: false,
      pending: true,
      status: "pending",
      invoiceId: INVOICE_ID,
      retry: {
        reason: "serve_failed",
        delivered: true,
      },
      links: { stellar: links.stellarTx(STELLAR_TX) },
    });
    expect(demoState.runs.at(-1)).toMatchObject({ status: "pending" });
  });

  it("does not auto-retry a non-timeout error", async () => {
    runDemoCall.mockRejectedValue(new Error("Arbitrum RPC is unavailable."));

    const response = await POST(demoRequest());
    expect(response.status).toBe(502);
    expect(retryMock).not.toHaveBeenCalled();
    const json = (await response.json()) as Record<string, unknown>;
    expect(json).toMatchObject({ ok: false, error: "Arbitrum RPC is unavailable." });
    expect(json.pending).toBeUndefined();
    expect(demoState.runs.at(-1)).toMatchObject({ status: "failed" });
    expect(demoState.lockReleases).toBe(1);
    expect(demoState.locks.size).toBe(0);
  });

  it("rejects a second run while the first holds the database lock", async () => {
    const gate: { finish: (() => void) | null } = { finish: null };
    runDemoCall.mockImplementation(
      () =>
        new Promise((resolve) => {
          gate.finish = () =>
            resolve({
              status: 200,
              ok: true,
              body: { report: "live" },
              text: "",
              invoiceId: INVOICE_ID,
              baseTx: BASE_TX,
              stellarTx: STELLAR_TX,
              lzGuid: GUID,
              links: {},
            });
        }),
    );

    const first = POST(demoRequest());
    await vi.waitFor(() => expect(gate.finish).not.toBeNull());
    const second = await POST(demoRequest());
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ ok: false, reason: "running" });
    expect(runDemoCall).toHaveBeenCalledTimes(1);

    gate.finish?.();
    expect((await first).status).toBe(200);
    expect(demoState.lockAcquires).toBe(1);
    expect(demoState.lockReleases).toBe(1);
    expect(demoState.locks.size).toBe(0);
  });

  it("keeps a normal paid run unchanged", async () => {
    runDemoCall.mockResolvedValue({
      status: 200,
      ok: true,
      body: { report: "live" },
      text: "",
      invoiceId: INVOICE_ID,
      baseTx: BASE_TX,
      stellarTx: STELLAR_TX,
      lzGuid: GUID,
      links: {},
    });

    const response = await POST(demoRequest());
    expect(response.status).toBe(200);
    expect(retryMock).not.toHaveBeenCalled();
    expect(runDemoCall).toHaveBeenCalledWith("http://localhost:3000", "asset-report");
    expect(await response.json()).toMatchObject({
      ok: true,
      status: 200,
      resource: "/api/premium/asset-report",
      invoiceId: INVOICE_ID,
      body: { report: "live" },
    });
    expect(demoState.runs.at(-1)).toMatchObject({ status: "ok" });
  });

  it("runs the selected endpoint", async () => {
    runDemoCall.mockResolvedValue({
      status: 200,
      ok: true,
      body: { sequence: 123 },
      text: "",
      invoiceId: INVOICE_ID,
      baseTx: BASE_TX,
      stellarTx: STELLAR_TX,
      lzGuid: GUID,
      links: {},
    });

    const response = await POST(demoRequest({ resource: "latest-ledger" }));
    expect(response.status).toBe(200);
    expect(runDemoCall).toHaveBeenCalledWith("http://localhost:3000", "latest-ledger");
    expect(await response.json()).toMatchObject({
      ok: true,
      resource: "/api/premium/latest-ledger",
      invoiceId: INVOICE_ID,
      body: { sequence: 123 },
    });
  });

  it("rejects an oversized request body without starting a run", async () => {
    const response = await POST(demoRequest({ resource: "latest-ledger", padding: "x".repeat(5_000) }));
    expect(response.status).toBe(413);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ ok: false, error: expect.stringContaining("at most") });
    expect(runDemoCall).not.toHaveBeenCalled();
    expect(demoState.lockAcquires).toBe(0);
  });

  it("rejects an unknown endpoint without starting a run", async () => {
    const response = await POST(demoRequest({ resource: "other" }));
    expect(response.status).toBe(400);
    expect(runDemoCall).not.toHaveBeenCalled();
    expect(demoState.lockAcquires).toBe(0);
    expect(demoState.lockReleases).toBe(0);
    expect(demoState.runs).toEqual([]);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: expect.stringContaining("Unknown resource"),
    });
  });
});
