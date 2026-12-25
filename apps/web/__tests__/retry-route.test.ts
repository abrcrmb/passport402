import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const retryMock = vi.hoisted(() => vi.fn());

vi.mock("../lib/retry-delivery", () => ({
  retryInvoiceDelivery: retryMock,
}));

import { POST } from "../app/api/passport/receipt/[invoiceId]/retry/route";

const INVOICE_ID = `0x${"11".repeat(32)}`;
const BASE_TX = `0x${"22".repeat(32)}`;
const STELLAR_TX = "33".repeat(32);
const PUBLIC_URL = "https://passport402.up.railway.app";

function retryRequest(origin?: string): Request {
  return new Request(`${PUBLIC_URL}/api/passport/receipt/${INVOICE_ID}/retry`, {
    method: "POST",
    headers: {
      host: "passport402.up.railway.app",
      "x-forwarded-proto": "https",
      ...(origin ? { origin } : {}),
    },
  });
}

function params(invoiceId: string): { params: Promise<{ invoiceId: string }> } {
  return { params: Promise.resolve({ invoiceId }) };
}

describe("POST /api/passport/receipt/[invoiceId]/retry", () => {
  beforeEach(() => {
    retryMock.mockReset();
    vi.stubEnv("PUBLIC_URL", PUBLIC_URL);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects a malformed invoice id before any retry work", async () => {
    const response = await POST(retryRequest(PUBLIC_URL), params("0x1234"));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ ok: false, error: "Invalid invoice id." });
    expect(retryMock).not.toHaveBeenCalled();
  });

  it("rejects a cross-origin POST", async () => {
    const response = await POST(retryRequest("https://evil.example"), params(INVOICE_ID));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ ok: false, error: "Cross-origin requests are not allowed." });
    expect(retryMock).not.toHaveBeenCalled();
  });

  it("retries the same invoice and reports a served result", async () => {
    retryMock.mockResolvedValue({
      ok: true,
      delivered: true,
      served: true,
      alreadyDelivered: false,
      reason: "delivered",
      message: "Payment settled on Stellar and the API served the report.",
      invoiceId: INVOICE_ID,
      baseTx: BASE_TX,
      stellarTx: STELLAR_TX,
      body: { report: "served" },
    });

    const response = await POST(retryRequest(PUBLIC_URL), params(INVOICE_ID.toUpperCase().replace("0X", "0x")));

    expect(retryMock).toHaveBeenCalledWith({ invoiceId: INVOICE_ID, baseUrl: PUBLIC_URL, source: "receipt" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      ok: true,
      delivered: true,
      served: true,
      alreadyDelivered: false,
      reason: "delivered",
      message: "Payment settled on Stellar and the API served the report.",
      invoiceId: INVOICE_ID,
      status: "served",
      stellarTx: STELLAR_TX,
    });
  });

  it("returns a clear pending state when delivery still cannot finish", async () => {
    retryMock.mockResolvedValue({
      ok: false,
      delivered: false,
      served: false,
      alreadyDelivered: false,
      reason: "not_verified",
      message: "LayerZero Scan has no payment message for this transaction yet.",
      invoiceId: INVOICE_ID,
      baseTx: BASE_TX,
    });

    const response = await POST(retryRequest(PUBLIC_URL), params(INVOICE_ID));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: false,
      delivered: false,
      served: false,
      alreadyDelivered: false,
      reason: "not_verified",
      message: "LayerZero Scan has no payment message for this transaction yet.",
      invoiceId: INVOICE_ID,
      status: "not_verified",
    });
  });

  it("returns already_paid when the invoice was served before the click", async () => {
    retryMock.mockResolvedValue({
      ok: true,
      delivered: true,
      served: true,
      alreadyDelivered: true,
      reason: "already_paid",
      message: "This payment is already settled and the API served the report.",
      invoiceId: INVOICE_ID,
      baseTx: BASE_TX,
      stellarTx: STELLAR_TX,
      body: { report: "cached" },
    });

    const response = await POST(retryRequest(PUBLIC_URL), params(INVOICE_ID));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      served: true,
      alreadyDelivered: true,
      reason: "already_paid",
      status: "served",
    });
  });
});
