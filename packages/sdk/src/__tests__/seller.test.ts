import { describe, expect, it, vi } from "vitest";
import { PAYMENT_REQUIRED_HEADER, PAYMENT_SIGNATURE_HEADER, decodePaymentRequired, encodeProof, createProof } from "../challenge.ts";
import { createMemoryInvoiceStore, openInvoiceDb } from "../db.ts";
import { withPassport } from "../seller.ts";
import type { PassportChainReader, Payment } from "../types.ts";
import { INVOICE_ID, ROUTER, SELLER, SETTLEMENT, USDC, USDC_SAC, paymentFor, testDeployment } from "./helpers.ts";

interface SetupOptions {
  paid?: boolean;
  payment?: Payment | null;
  settlementTx?: (invoiceId: string) => Promise<string | null>;
  handler?: () => Promise<{ status?: number; body?: unknown }> | { status?: number; body?: unknown };
}

function setup(options: SetupOptions = {}) {
  let clock = 1_000_000;
  const isPaid = vi.fn(async () => options.paid ?? false);
  const getPayment = vi.fn(async () => options.payment ?? null);
  const settlementTx = options.settlementTx ? vi.fn(options.settlementTx) : undefined;
  const chain: PassportChainReader = { isPaid, getPayment, ...(settlementTx ? { settlementTx } : {}) };
  const store = createMemoryInvoiceStore();
  const handler = vi.fn(
    options.handler ??
      (async () => ({
        status: 200,
        body: { asset: "USDC:GBBD47...", trustlines: 3 },
      })),
  );
  const middleware = withPassport(handler, {
    price: "0.25",
    stellarAddress: SELLER,
    description: "Stellar asset report",
    mimeType: "application/json",
    deployment: testDeployment,
    store,
    chain,
    now: () => clock,
  });
  return {
    middleware,
    handler,
    store,
    isPaid,
    getPayment,
    settlementTx,
    advance: (seconds: number) => {
      clock += seconds;
    },
  };
}

function challengeRequest(url = "http://localhost/api/premium/asset-report"): Request {
  return new Request(url, { method: "GET" });
}

function proofRequest(invoiceId: string, txHash = "0x" + "11".repeat(32), url = "http://localhost/api/premium/asset-report"): Request {
  return new Request(url, {
    method: "GET",
    headers: { [PAYMENT_SIGNATURE_HEADER]: encodeProof(createProof({ invoiceId, txHash })) },
  });
}

describe("withPassport", () => {
  it("returns 402 with an x402 challenge and stores a challenged invoice", async () => {
    const { middleware, store } = setup();
    const response = await middleware(challengeRequest());
    expect(response.status).toBe(402);
    const header = response.headers.get(PAYMENT_REQUIRED_HEADER);
    expect(header).toBeTruthy();
    const challenge = decodePaymentRequired(header as string);
    const accept = challenge.accepts[0];
    expect(accept?.scheme).toBe("passport");
    expect(accept?.amount).toBe("250000");
    expect(accept?.asset.toLowerCase()).toBe(USDC.toLowerCase());
    expect(accept?.payTo.toLowerCase()).toBe(ROUTER.toLowerCase());
    expect(accept?.extra.stellarSeller).toBe(SELLER);
    expect(accept?.extra.stellarSettlement).toBe(SETTLEMENT);
    expect(accept?.extra.stellarAsset).toBe(USDC_SAC);
    expect(accept?.extra.stellarAmount).toBe("2500000");
    expect(challenge.resource.url).toBe("http://localhost/api/premium/asset-report");

    const body = (await response.json()) as { invoiceId: string; payWith: string; receipt: string };
    expect(body.invoiceId).toBe(accept?.extra.invoiceId);
    expect(body.payWith).toBe("passport-fetch");
    expect(body.receipt).toBe(`/api/passport/receipt/${body.invoiceId}`);
    const invoice = await store.getInvoice(body.invoiceId);
    expect(invoice?.status).toBe("challenged");
    expect(invoice?.price6).toBe("250000");
    expect(invoice?.price7).toBe("2500000");
    expect(invoice?.seller).toBe(SELLER);
  });

  it("returns 202 while unpaid, then 200 when Stellar says paid", async () => {
    let paid = false;
    const payment = paymentFor(INVOICE_ID);
    const isPaid = vi.fn(async () => paid);
    const getPayment = vi.fn(async () => (paid ? payment : null));
    let clock = 1_000_000;
    const store = createMemoryInvoiceStore();
    const handler = vi.fn(async () => ({ status: 200, body: { ok: true } }));
    const middleware = withPassport(handler, {
      price: "0.25",
      stellarAddress: SELLER,
      deployment: testDeployment,
      store,
      chain: { isPaid, getPayment },
      now: () => clock,
    });

    const challenge = await middleware(challengeRequest());
    const { invoiceId } = (await challenge.json()) as { invoiceId: string };

    const pending = await middleware(proofRequest(invoiceId));
    expect(pending.status).toBe(202);
    expect(pending.headers.get("Location")).toBe(`/api/passport/receipt/${invoiceId}`);
    expect(pending.headers.get("Retry-After")).toBe("2");
    expect(handler).not.toHaveBeenCalled();
    const afterProof = await store.getInvoice(invoiceId);
    expect(afterProof?.status).toBe("proof_received");
    expect(afterProof?.baseTx).toBe("0x" + "11".repeat(32));

    // 1 s read cache: a quick retry does not call Stellar again.
    const cachedPending = await middleware(proofRequest(invoiceId));
    expect(cachedPending.status).toBe(202);
    expect(isPaid).toHaveBeenCalledTimes(1);

    paid = true;
    clock += 2;
    const served = await middleware(proofRequest(invoiceId));
    expect(served.status).toBe(200);
    expect(await served.json()).toEqual({ ok: true });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(getPayment).toHaveBeenCalledWith(invoiceId);
    const invoice = await store.getInvoice(invoiceId);
    expect(invoice?.status).toBe("served");
    expect(invoice?.paidAt).toBe(clock);
    expect(invoice?.servedPayload).toBe(JSON.stringify({ ok: true }));

    // Idempotent retry within 15 min serves the cached payload and skips the handler.
    clock += 60;
    const retry = await middleware(proofRequest(invoiceId));
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ ok: true });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("calls the handler again after the 15-min cache window", async () => {
    const { middleware, handler, store, advance } = setup({ paid: true, payment: paymentFor(INVOICE_ID) });
    const challenge = await middleware(challengeRequest());
    const { invoiceId } = (await challenge.json()) as { invoiceId: string };
    expect((await middleware(proofRequest(invoiceId))).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    advance(15 * 60 + 1);
    const again = await middleware(proofRequest(invoiceId));
    expect(again.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(2);
    expect((await store.getInvoice(invoiceId))?.status).toBe("served");
  });

  it("stores the Stellar settlement tx on the served invoice", async () => {
    const txHash = "5452d48d47b7d939e08f218294c1c2c2c8038404f79d0f5eab64534f237980a2";
    const { middleware, store, settlementTx } = setup({
      paid: true,
      payment: paymentFor(INVOICE_ID),
      settlementTx: async () => txHash,
    });
    const challenge = await middleware(challengeRequest());
    const { invoiceId } = (await challenge.json()) as { invoiceId: string };
    const response = await middleware(proofRequest(invoiceId));
    expect(response.status).toBe(200);
    expect(settlementTx).toHaveBeenCalledWith(invoiceId);
    expect((await store.getInvoice(invoiceId))?.stellarTx).toBe(txHash);
  });

  it("serves when the settlement tx lookup fails", async () => {
    const { middleware, store } = setup({
      paid: true,
      payment: paymentFor(INVOICE_ID),
      settlementTx: async () => {
        throw new Error("rpc down");
      },
    });
    const challenge = await middleware(challengeRequest());
    const { invoiceId } = (await challenge.json()) as { invoiceId: string };
    const response = await middleware(proofRequest(invoiceId));
    expect(response.status).toBe(200);
    expect((await store.getInvoice(invoiceId))?.stellarTx).toBeNull();
  });

  it("returns 403 for a resource mismatch", async () => {
    const { middleware, isPaid } = setup();
    const challenge = await middleware(challengeRequest("http://localhost/api/a"));
    const { invoiceId } = (await challenge.json()) as { invoiceId: string };
    const response = await middleware(
      proofRequest(invoiceId, "0x" + "22".repeat(32), "http://localhost/api/b"),
    );
    expect(response.status).toBe(403);
    expect(isPaid).not.toHaveBeenCalled();
  });

  it("binds the invoice to the full URL including the query string", async () => {
    const { middleware, isPaid } = setup({ paid: true, payment: paymentFor(INVOICE_ID) });
    const challenge = await middleware(challengeRequest("http://localhost/api/premium/asset-report?asset=A"));
    const { invoiceId } = (await challenge.json()) as { invoiceId: string };
    const other = await middleware(
      proofRequest(invoiceId, "0x" + "11".repeat(32), "http://localhost/api/premium/asset-report?asset=B"),
    );
    expect(other.status).toBe(403);
    expect(isPaid).not.toHaveBeenCalled();
    const same = await middleware(
      proofRequest(invoiceId, "0x" + "11".repeat(32), "http://localhost/api/premium/asset-report?asset=A"),
    );
    expect(same.status).toBe(200);
  });

  it("requires the proof tx hash for a cached payload", async () => {
    const { middleware, handler } = setup({ paid: true, payment: paymentFor(INVOICE_ID) });
    const challenge = await middleware(challengeRequest());
    const { invoiceId } = (await challenge.json()) as { invoiceId: string };
    expect((await middleware(proofRequest(invoiceId))).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);

    const noTx = new Request("http://localhost/api/premium/asset-report", {
      headers: { [PAYMENT_SIGNATURE_HEADER]: encodeProof(createProof({ invoiceId })) },
    });
    expect((await middleware(noTx)).status).toBe(403);
    expect((await middleware(proofRequest(invoiceId, "0x" + "22".repeat(32)))).status).toBe(403);

    const retry = await middleware(proofRequest(invoiceId));
    expect(retry.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("returns a new 402 and marks the invoice failed when the Stellar payment does not match", async () => {
    const wrongSeller = "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ27";
    const { middleware, store } = setup({
      paid: true,
      payment: paymentFor(INVOICE_ID, { seller: wrongSeller }),
    });
    const challenge = await middleware(challengeRequest());
    const { invoiceId } = (await challenge.json()) as { invoiceId: string };
    const response = await middleware(proofRequest(invoiceId));
    expect(response.status).toBe(402);
    expect(response.headers.get(PAYMENT_REQUIRED_HEADER)).toBeTruthy();
    const body = (await response.json()) as { error: string; invoiceId: string };
    expect(body.error).toContain("Payment does not match this invoice");
    expect(body.invoiceId).not.toBe(invoiceId);
    expect((await store.getInvoice(invoiceId))?.status).toBe("failed");
    expect((await store.getInvoice(body.invoiceId))?.status).toBe("challenged");
  });

  it("returns a new 402 for an unknown or invalid proof", async () => {
    const { middleware, store } = setup();
    const unknown = await middleware(proofRequest(INVOICE_ID));
    expect(unknown.status).toBe(402);
    const unknownBody = (await unknown.json()) as { invoiceId: string };
    expect(unknownBody.invoiceId).not.toBe(INVOICE_ID);
    expect((await store.getInvoice(unknownBody.invoiceId))?.status).toBe("challenged");

    const invalid = new Request("http://localhost/api/premium/asset-report", {
      headers: { [PAYMENT_SIGNATURE_HEADER]: "not-valid" },
    });
    const badResponse = await middleware(invalid);
    expect(badResponse.status).toBe(402);
    expect(badResponse.headers.get(PAYMENT_REQUIRED_HEADER)).toBeTruthy();
  });

  it("returns 500 and marks the invoice failed when the paid handler throws", async () => {
    const { middleware, store } = setup({
      paid: true,
      payment: paymentFor(INVOICE_ID),
      handler: async () => {
        throw new Error("boom");
      },
    });
    const challenge = await middleware(challengeRequest());
    const { invoiceId } = (await challenge.json()) as { invoiceId: string };
    const response = await middleware(proofRequest(invoiceId));
    expect(response.status).toBe(500);
    expect((await store.getInvoice(invoiceId))?.status).toBe("failed");
  });

  it("works with the SQLite invoice store", async () => {
    let clock = 1_000_000;
    const db = openInvoiceDb(":memory:");
    const middleware = withPassport(async () => ({ status: 200, body: { stored: true } }), {
      price: "0.25",
      stellarAddress: SELLER,
      deployment: testDeployment,
      store: db,
      chain: { isPaid: async () => true, getPayment: async () => paymentFor(INVOICE_ID) },
      now: () => clock,
    });
    const challenge = await middleware(challengeRequest());
    const { invoiceId } = (await challenge.json()) as { invoiceId: string };
    const response = await middleware(proofRequest(invoiceId));
    expect(response.status).toBe(200);
    const invoice = await db.getInvoice(invoiceId);
    expect(invoice?.status).toBe("served");
    expect(invoice?.price7).toBe("2500000");
    await db.close();
    clock += 1;
  });

  it("prunes unpaid invoices after 15 minutes and keeps served rows", async () => {
    const { middleware, store, advance } = setup({ paid: true, payment: paymentFor(INVOICE_ID) });
    const first = await middleware(challengeRequest());
    const { invoiceId: oldUnpaid } = (await first.json()) as { invoiceId: string };
    const second = await middleware(challengeRequest());
    const { invoiceId: oldPaid } = (await second.json()) as { invoiceId: string };
    expect((await middleware(proofRequest(oldPaid))).status).toBe(200);
    advance(15 * 60 + 1);
    const third = await middleware(challengeRequest());
    expect(third.status).toBe(402);
    expect(await store.getInvoice(oldUnpaid)).toBeUndefined();
    expect((await store.getInvoice(oldPaid))?.status).toBe("served");
  });

  it("returns 429 when too many new invoices are created in the window", async () => {
    let clock = 1_000_000;
    const store = createMemoryInvoiceStore();
    const middleware = withPassport(async () => ({ status: 200, body: { ok: true } }), {
      price: "0.25",
      stellarAddress: SELLER,
      deployment: testDeployment,
      store,
      chain: { isPaid: async () => false, getPayment: async () => null },
      now: () => clock,
      maxNewInvoicesPerWindow: 2,
      invoiceWindowSeconds: 60,
    });
    expect((await middleware(challengeRequest())).status).toBe(402);
    expect((await middleware(challengeRequest())).status).toBe(402);
    const limited = await middleware(challengeRequest());
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("10");
    const body = (await limited.json()) as { error: string };
    expect(body.error).toContain("Too many new invoices");
    clock += 61;
    expect((await middleware(challengeRequest())).status).toBe(402);
  });

  it("prunes stale unpaid rows and counts recent invoices in SQLite", async () => {
    const db = openInvoiceDb(":memory:");
    const base = {
      resource: "/api/premium/asset-report",
      seller: SELLER,
      price6: "250000",
      price7: "2500000",
      proofAt: null,
      paidAt: null,
      servedAt: null,
      baseTx: null,
      lzGuid: null,
      stellarTx: null,
      servedPayload: null,
    };
    await db.createInvoice({ ...base, id: "0x" + "aa".repeat(32), status: "challenged", createdAt: 100 });
    await db.createInvoice({ ...base, id: "0x" + "bb".repeat(32), status: "proof_received", createdAt: 100 });
    await db.createInvoice({ ...base, id: "0x" + "cc".repeat(32), status: "served", createdAt: 100 });
    await db.createInvoice({ ...base, id: "0x" + "dd".repeat(32), status: "challenged", createdAt: 500 });
    expect(await db.countInvoicesSince(400)).toBe(1);
    expect(await db.pruneUnpaidInvoices(400)).toBe(2);
    expect(await db.getInvoice("0x" + "aa".repeat(32))).toBeUndefined();
    expect(await db.getInvoice("0x" + "bb".repeat(32))).toBeUndefined();
    expect((await db.getInvoice("0x" + "cc".repeat(32)))?.status).toBe("served");
    expect((await db.getInvoice("0x" + "dd".repeat(32)))?.status).toBe("challenged");
    expect(await db.countInvoicesSince(0)).toBe(2);
    await db.close();
  });
});
