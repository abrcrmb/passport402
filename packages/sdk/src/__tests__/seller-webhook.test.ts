import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  buildSellerWebhookEvent,
  deliverSellerWebhook,
  invoiceWebhookSummary,
  sendSellerWebhookFromEnv,
  sellerWebhookConfig,
  signSellerWebhookBody,
} from "../seller-webhook.js";

const INVOICE = {
  id: "0x" + "11".repeat(32),
  resource: "/api/premium/latest-ledger",
  seller: "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26",
  price6: "250000",
  price7: "2500000",
  status: "served" as const,
  createdAt: 1_800_000_000,
  proofAt: 1_800_000_010,
  paidAt: 1_800_000_020,
  servedAt: 1_800_000_030,
  baseTx: "0x" + "aa".repeat(32),
  lzGuid: "0x" + "bb".repeat(32),
  stellarTx: "cc".repeat(32),
  servedPayload: '{"secret":"do not send"}',
};

const NOW = 1_800_000_045_000;

describe("signed seller webhooks", () => {
  it("builds public events without served payloads", () => {
    const event = buildSellerWebhookEvent("invoice.served", INVOICE, { nowMs: NOW, id: "evt-1" });
    expect(event).toEqual({
      id: "evt-1",
      event: "invoice.served",
      createdAt: new Date(NOW).toISOString(),
      createdAtSeconds: 1_800_000_045,
      invoice: {
        invoiceId: INVOICE.id,
        resource: INVOICE.resource,
        seller: INVOICE.seller,
        price6: INVOICE.price6,
        price7: INVOICE.price7,
        status: "served",
        createdAt: 1_800_000_000,
        proofAt: 1_800_000_010,
        paidAt: 1_800_000_020,
        servedAt: 1_800_000_030,
        baseTx: INVOICE.baseTx,
        lzGuid: INVOICE.lzGuid,
        stellarTx: INVOICE.stellarTx,
      },
    });
    expect(JSON.stringify(event)).not.toContain("do not send");
    expect(invoiceWebhookSummary(INVOICE).status).toBe("served");
  });

  it("signs the exact body and sends event headers", async () => {
    const secret = "test-webhook-secret";
    const event = buildSellerWebhookEvent("invoice.paid", { ...INVOICE, status: "paid" }, { nowMs: NOW, id: "evt-2" });
    const body = JSON.stringify(event);
    expect(signSellerWebhookBody(body, secret)).toBe(
      `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
    );
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("x-passport-event")).toBe("invoice.paid");
      expect(headers.get("x-passport-event-id")).toBe("evt-2");
      expect(headers.get("x-passport-signature")).toBe(signSellerWebhookBody(String(init?.body), secret));
      return new Response(null, { status: 204 });
    });
    const result = await deliverSellerWebhook({
      url: "https://hooks.example.test/passport",
      secret,
      event,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(result).toEqual({ status: 204, eventId: "evt-2" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stays off without both env values and returns failures without leaking secrets", async () => {
    expect(sellerWebhookConfig({})).toBeNull();
    expect(sellerWebhookConfig({ SELLER_WEBHOOK_URL: "https://x.test" })).toBeNull();
    expect(
      sellerWebhookConfig({ SELLER_WEBHOOK_URL: "https://x.test", SELLER_WEBHOOK_SECRET: "s" }),
    ).toEqual({ url: "https://x.test", secret: "s" });
    const secret = "super-secret-value";
    await expect(
      deliverSellerWebhook({
        url: "https://hooks.example.test/passport",
        secret,
        event: buildSellerWebhookEvent("invoice.failed", INVOICE, { nowMs: NOW }),
        fetchImpl: (async () => {
          throw new Error(`connect failed ${secret}`);
        }) as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/delivery failed/);
    const failed = await sendSellerWebhookFromEnv({
      event: "invoice.retried",
      invoice: INVOICE,
      retry: { reason: "served", served: true },
      env: { SELLER_WEBHOOK_URL: "https://hooks.example.test/passport", SELLER_WEBHOOK_SECRET: secret },
      fetchImpl: (async () => new Response("bad", { status: 500 })) as unknown as typeof fetch,
    }).catch((error) => error as Error);
    expect(failed).toBeInstanceOf(Error);
    expect(String(failed)).toContain("HTTP 500");
    expect(String(failed)).not.toContain(secret);
  });
});
