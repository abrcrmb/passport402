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
  retryCalls: [] as Record<string, unknown>[],
  retryResult: null as Record<string, unknown> | null,
}));

const retryMock = vi.hoisted(() =>
  vi.fn(async (input: Record<string, unknown>) => {
    state.retryCalls.push(input);
    return (
      state.retryResult ?? {
        ok: false,
        delivered: false,
        served: false,
        alreadyDelivered: false,
        reason: "not_verified",
        message: "LayerZero Scan has no payment message for this transaction yet.",
        invoiceId: input.invoiceId,
      }
    );
  }),
);

vi.mock("../lib/retry-delivery", () => ({
  retryInvoiceDelivery: retryMock,
}));

vi.mock("../lib/db", () => ({
  getInvoiceDb: () => ({
    listInvoices: async (limit = 20) => state.invoices.slice(0, limit),
    kvGet: async (key: string) => state.kv.get(key),
    kvSet: async (key: string, value: string) => {
      state.kv.set(key, value);
    },
  }),
}));

import { isOperatorAuthorized, operatorAuthFailureResponse } from "../lib/operator-auth";
import { listProofReceivedInvoices } from "../lib/operator";
import { recordRetryNote, readRetryNote, retryNoteKey } from "../lib/retry-notes";
import { POST } from "../app/api/operator/retry/[invoiceId]/route";
import { POST as POST_TEST_ALERT } from "../app/api/operator/missed-fill/test/route";

const NOW = 1_800_000_000;
const PUBLIC_URL = "https://passport402.up.railway.app";
const SELLER = "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26";
const TOKEN = "operator-test-token";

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
    createdAt: NOW - 120,
    proofAt: NOW - 60,
    paidAt: null,
    servedAt: null,
    baseTx: `0x${"ab".repeat(32)}`,
    lzGuid: null,
    stellarTx: null,
    servedPayload: null,
    ...overrides,
  };
}

function basic(password: string, username = "operator"): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}

function operatorRequest(id: string, options: { auth?: string; origin?: string } = {}): Request {
  return new Request(`${PUBLIC_URL}/api/operator/retry/${id}`, {
    method: "POST",
    headers: {
      host: "passport402.up.railway.app",
      "x-forwarded-proto": "https",
      ...(options.auth ? { authorization: options.auth } : {}),
      ...(options.origin ? { origin: options.origin } : {}),
    },
  });
}

function params(id: string): { params: Promise<{ invoiceId: string }> } {
  return { params: Promise.resolve({ invoiceId: id }) };
}

describe("operator auth", () => {
  beforeEach(() => {
    vi.stubEnv("OPERATOR_TOKEN", TOKEN);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("denies access when the operator token is not configured", () => {
    vi.stubEnv("OPERATOR_TOKEN", "");
    const headers = new Headers({ authorization: basic(TOKEN) });
    expect(isOperatorAuthorized(headers)).toBe(false);
    const response = operatorAuthFailureResponse();
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("accepts only Basic auth with username operator and the configured token", () => {
    expect(isOperatorAuthorized(new Headers())).toBe(false);
    expect(isOperatorAuthorized(new Headers({ authorization: basic("wrong") }))).toBe(false);
    expect(isOperatorAuthorized(new Headers({ authorization: basic(TOKEN, "someone") }))).toBe(false);
    expect(isOperatorAuthorized(new Headers({ authorization: `Bearer ${TOKEN}` }))).toBe(false);
    expect(isOperatorAuthorized(new Headers({ authorization: "Basic !!!" }))).toBe(false);
    expect(isOperatorAuthorized(new Headers({ authorization: basic(TOKEN) }))).toBe(true);
  });

  it("returns a Basic challenge for a missing or wrong credential", () => {
    const response = operatorAuthFailureResponse();
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("Basic");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});

describe("retry notes", () => {
  beforeEach(() => {
    state.kv.clear();
  });

  it("stores and reads the last retry note, bounded in size", async () => {
    const id = invoiceId(1).toUpperCase().replace("0X", "0x");
    await recordRetryNote(id, {
      at: NOW,
      source: "operator",
      reason: "not_verified",
      message: "m".repeat(400),
      delivered: false,
      served: false,
    });

    const raw = state.kv.get(retryNoteKey(invoiceId(1)));
    expect(raw).toBeTruthy();
    const note = await readRetryNote(invoiceId(1));
    expect(note).toMatchObject({
      at: NOW,
      source: "operator",
      reason: "not_verified",
      delivered: false,
      served: false,
    });
    expect(note?.message).toHaveLength(300);
  });

  it("returns null for missing or invalid notes", async () => {
    expect(await readRetryNote(invoiceId(2))).toBeNull();
    state.kv.set(retryNoteKey(invoiceId(2)), "{bad json");
    expect(await readRetryNote(invoiceId(2))).toBeNull();
    state.kv.set(retryNoteKey(invoiceId(2)), JSON.stringify({ at: "soon", reason: "x", message: "y" }));
    expect(await readRetryNote(invoiceId(2))).toBeNull();
  });
});

describe("operator pending list", () => {
  beforeEach(() => {
    state.invoices = [];
    state.kv.clear();
  });

  it("lists only proof_received invoices, oldest first, with the last retry note", async () => {
    state.invoices = [
      makeInvoice(1, { id: "0xserved", status: "served" }),
      makeInvoice(2, { id: "0xchallenged", status: "challenged" }),
      makeInvoice(3, { proofAt: NOW - 10 }),
      makeInvoice(4, { proofAt: NOW - 60 }),
    ];
    await recordRetryNote(invoiceId(4), {
      at: NOW - 5,
      source: "background",
      reason: "not_verified",
      message: "LayerZero DVNs have not verified this message yet.",
      delivered: false,
      served: false,
    });

    const rows = await listProofReceivedInvoices();
    expect(rows.map((row) => row.invoiceId)).toEqual([invoiceId(4), invoiceId(3)]);
    expect(rows[0]?.lastRetry).toMatchObject({
      source: "background",
      reason: "not_verified",
      message: "LayerZero DVNs have not verified this message yet.",
    });
    expect(rows[1]?.lastRetry).toBeNull();
    expect(rows[0]?.links).toEqual({
      base: "https://sepolia.arbiscan.io/tx/0xabababababababababababababababababababababababababababababababab",
      lzScan: "https://testnet.layerzeroscan.com/tx/0xabababababababababababababababababababababababababababababababab",
      receiptPage: `/receipt/${invoiceId(4)}`,
    });
  });
});

describe("POST /api/operator/missed-fill/test", () => {
  const WEBHOOK = "https://hooks.example.test/services/secret-token";

  beforeEach(() => {
    state.kv.clear();
    vi.stubEnv("OPERATOR_TOKEN", TOKEN);
    vi.stubEnv("PUBLIC_URL", PUBLIC_URL);
    vi.stubEnv("MISSED_FILL_WEBHOOK_URL", WEBHOOK);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function alertRequest(options: { auth?: string; origin?: string } = {}): Request {
    return new Request(`${PUBLIC_URL}/api/operator/missed-fill/test`, {
      method: "POST",
      headers: {
        host: "passport402.up.railway.app",
        "x-forwarded-proto": "https",
        ...(options.auth ? { authorization: options.auth } : {}),
        ...(options.origin ? { origin: options.origin } : {}),
      },
    });
  }

  it("rejects a request without operator auth before sending anything", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const response = await POST_TEST_ALERT(alertRequest());
    expect(response.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin POST even with valid auth", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const response = await POST_TEST_ALERT(
      alertRequest({ auth: basic(TOKEN), origin: "https://evil.example" }),
    );
    expect(response.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends one test alert and changes no stored rows", async () => {
    const fetchSpy = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const response = await POST_TEST_ALERT(
      alertRequest({ auth: basic(TOKEN), origin: PUBLIC_URL }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ok: true,
      sent: true,
      event: "missed_fill_test",
      skipped: null,
      message: null,
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(WEBHOOK);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toMatchObject({ event: "missed_fill_test", test: true });
    expect(state.kv.size).toBe(0);
  });

  it("returns 503 when the monitor webhook is not set", async () => {
    vi.stubEnv("MISSED_FILL_WEBHOOK_URL", "");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const response = await POST_TEST_ALERT(
      alertRequest({ auth: basic(TOKEN), origin: PUBLIC_URL }),
    );
    expect(response.status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
    const body = (await response.json()) as { ok: boolean; message: string };
    expect(body.ok).toBe(false);
    expect(body.message).not.toContain("secret-token");
  });
});

describe("POST /api/operator/retry/[invoiceId]", () => {
  beforeEach(() => {
    state.retryCalls.length = 0;
    state.retryResult = null;
    retryMock.mockClear();
    vi.stubEnv("OPERATOR_TOKEN", TOKEN);
    vi.stubEnv("PUBLIC_URL", PUBLIC_URL);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects a request without operator auth before any retry work", async () => {
    const response = await POST(operatorRequest(invoiceId(1)), params(invoiceId(1)));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("Basic");
    expect(retryMock).not.toHaveBeenCalled();
  });

  it("rejects a wrong operator password", async () => {
    const response = await POST(
      operatorRequest(invoiceId(1), { auth: basic("wrong") }),
      params(invoiceId(1)),
    );
    expect(response.status).toBe(401);
    expect(retryMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed invoice id before any retry work", async () => {
    const response = await POST(operatorRequest("0x1234", { auth: basic(TOKEN) }), params("0x1234"));
    expect(response.status).toBe(400);
    expect(retryMock).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin POST even with valid auth", async () => {
    const response = await POST(
      operatorRequest(invoiceId(1), { auth: basic(TOKEN), origin: "https://evil.example" }),
      params(invoiceId(1)),
    );
    expect(response.status).toBe(403);
    expect(retryMock).not.toHaveBeenCalled();
  });

  it("retries the invoice with the operator source and reports a served result", async () => {
    state.retryResult = {
      ok: true,
      delivered: true,
      served: true,
      alreadyDelivered: false,
      reason: "delivered",
      message: "Payment settled on Stellar and the API served the report.",
      invoiceId: invoiceId(1),
      stellarTx: "33".repeat(32),
    };

    const response = await POST(
      operatorRequest(invoiceId(1).toUpperCase().replace("0X", "0x"), {
        auth: basic(TOKEN),
        origin: PUBLIC_URL,
      }),
      params(invoiceId(1)),
    );

    expect(retryMock).toHaveBeenCalledWith({
      invoiceId: invoiceId(1),
      baseUrl: PUBLIC_URL,
      source: "operator",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ok: true,
      delivered: true,
      served: true,
      alreadyDelivered: false,
      reason: "delivered",
      message: "Payment settled on Stellar and the API served the report.",
      invoiceId: invoiceId(1),
      status: "served",
      stellarTx: "33".repeat(32),
    });
  });
});
