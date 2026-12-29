import { describe, expect, it, vi } from "vitest";
import {
  PAYMENT_REQUIRED_HEADER,
  PAYMENT_RESPONSE_HEADER,
  PAYMENT_SIGNATURE_HEADER,
  decodeAnyProof,
  decodeHeaderJson,
  decodePaymentRequired,
  encodeHeaderJson,
  isExactStellarAccept,
} from "../challenge.ts";
import { createMemoryInvoiceStore } from "../db.ts";
import { withPassport } from "../seller.ts";
import type { PassportChainReader } from "../types.ts";
import { ROUTER, SELLER, SETTLEMENT, USDC_SAC, jsonResponse, testDeployment } from "./helpers.ts";

const URL_UNDER_TEST = "http://localhost/api/premium/asset-report";
const STELLAR_TX = "cd".repeat(32);
const PAYER = "GAIESLJF4JKF4HWHBI4QDTMGGHCTCSUIFILADTJISVOVV5TXJX2BASAO";

function exactAccept(overrides: Record<string, unknown> = {}) {
  return {
    scheme: "exact",
    network: "stellar:testnet",
    amount: "2500000",
    asset: USDC_SAC,
    payTo: SELLER,
    maxTimeoutSeconds: 300,
    extra: { areFeesSponsored: true },
    ...overrides,
  };
}

function exactProofHeader(overrides: Record<string, unknown> = {}) {
  return encodeHeaderJson({
    x402Version: 2,
    resource: { url: URL_UNDER_TEST, description: "Stellar asset report", mimeType: "application/json" },
    accepted: exactAccept(overrides),
    payload: { transaction: "AAAAAgAAAABtest" },
  });
}

function setup(options: {
  facilitator?: "ok" | "verify-invalid" | "settle-fail" | "down";
  fallbackUrl?: string;
  x402Stellar?: boolean;
  handler?: () => Promise<{ status?: number; body?: unknown }>;
} = {}) {
  const isPaid = vi.fn(async () => false);
  const getPayment = vi.fn(async () => null);
  const chain: PassportChainReader = { isPaid, getPayment };
  const store = createMemoryInvoiceStore();
  const handler = vi.fn(options.handler ?? (async () => ({ status: 200, body: { asset: "USDC", trustlines: 3 } })));
  const facilitatorCalls: string[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    facilitatorCalls.push(url);
    if (options.facilitator === "down") throw new Error("network down");
    if (url.endsWith("/supported")) {
      return jsonResponse({
        kinds: [
          {
            x402Version: 2,
            scheme: "exact",
            network: "stellar:testnet",
            extra: { areFeesSponsored: true },
          },
        ],
      });
    }
    if (url.endsWith("/verify")) {
      if (options.facilitator === "verify-invalid") {
        return jsonResponse({ isValid: false, invalidReason: "invalid_exact_stellar_payload", invalidMessage: "bad signature" });
      }
      return jsonResponse({ isValid: true, payer: PAYER });
    }
    if (url.endsWith("/settle")) {
      if (options.facilitator === "settle-fail") {
        return jsonResponse({ success: false, errorReason: "settle_failed", errorMessage: "simulation failed", transaction: "", network: "stellar:testnet" });
      }
      return jsonResponse({ success: true, transaction: STELLAR_TX, network: "stellar:testnet", payer: PAYER });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  const middleware = withPassport(handler, {
    price: "0.25",
    stellarAddress: SELLER,
    description: "Stellar asset report",
    mimeType: "application/json",
    deployment: testDeployment,
    store,
    chain,
    now: () => 1_000_000,
    x402Stellar: options.x402Stellar,
    x402FacilitatorUrl: "https://facilitator.example",
    x402FallbackFacilitatorUrl: options.fallbackUrl ?? "",
    fetchImpl: fetchImpl as unknown as typeof fetch,
  });
  return { middleware, handler, store, isPaid, facilitatorCalls, fetchImpl };
}

function paidExactRequest(header = exactProofHeader()): Request {
  return new Request(URL_UNDER_TEST, {
    method: "GET",
    headers: { [PAYMENT_SIGNATURE_HEADER]: header },
  });
}

describe("standard x402 Stellar exact option", () => {
  it("offers both passport and standard exact on Stellar", async () => {
    const { middleware } = setup();
    const response = await middleware(new Request(URL_UNDER_TEST));
    expect(response.status).toBe(402);
    const challenge = decodePaymentRequired(response.headers.get(PAYMENT_REQUIRED_HEADER) as string);
    expect(challenge.accepts).toHaveLength(2);
    expect(challenge.accepts[0]?.scheme).toBe("passport");
    const exact = challenge.accepts[1];
    expect(exact && isExactStellarAccept(exact)).toBe(true);
    if (!exact || !isExactStellarAccept(exact)) throw new Error("missing exact accept");
    expect(exact.network).toBe("stellar:testnet");
    expect(exact.amount).toBe("2500000");
    expect(exact.asset).toBe(USDC_SAC);
    expect(exact.payTo).toBe(SELLER);
    expect(exact.maxTimeoutSeconds).toBe(300);
    expect(exact.extra.areFeesSponsored).toBe(true);
  });

  it("handles a standard exact proof through verify and settle, then serves", async () => {
    const { middleware, handler, store, isPaid, facilitatorCalls } = setup();
    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ asset: "USDC", trustlines: 3 });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(isPaid).not.toHaveBeenCalled();
    expect(facilitatorCalls).toEqual([
      "https://facilitator.example/supported",
      "https://facilitator.example/verify",
      "https://facilitator.example/settle",
    ]);

    const settleHeader = response.headers.get(PAYMENT_RESPONSE_HEADER);
    expect(settleHeader).toBeTruthy();
    const settle = decodeHeaderJson(settleHeader as string) as Record<string, unknown>;
    expect(settle).toMatchObject({
      success: true,
      transaction: STELLAR_TX,
      network: "stellar:testnet",
      payer: PAYER,
    });

    expect(await store.countInvoicesSince?.(0)).toBe(1);
  });

  it("serves through a Response returned by the handler and passes payer context", async () => {
    const seen: unknown[] = [];
    const middleware = withPassport(
      async (_request, context) => {
        seen.push(context);
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json", "x-handler": "yes" },
        });
      },
      {
        price: "0.25",
        stellarAddress: SELLER,
        deployment: testDeployment,
        store: createMemoryInvoiceStore(),
        chain: { isPaid: async () => false, getPayment: async () => null },
        fetchImpl: (async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.endsWith("/supported")) {
            return jsonResponse({ kinds: [{ x402Version: 2, scheme: "exact", network: "stellar:testnet", extra: { areFeesSponsored: true } }] });
          }
          if (url.endsWith("/verify")) return jsonResponse({ isValid: true, payer: PAYER });
          return jsonResponse({ success: true, transaction: STELLAR_TX, network: "stellar:testnet", payer: PAYER });
        }) as unknown as typeof fetch,
      },
    );
    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(200);
    expect(response.headers.get("x-handler")).toBe("yes");
    expect(response.headers.get(PAYMENT_RESPONSE_HEADER)).toBeTruthy();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      payment: { seller: SELLER, amount7: 2_500_000n, payer: PAYER },
    });
  });

  it("rejects a mismatched payment option without calling the facilitator", async () => {
    const { middleware, handler, store, facilitatorCalls } = setup();
    const response = await middleware(paidExactRequest(exactProofHeader({ amount: "1000000" })));
    expect(response.status).toBe(402);
    expect(handler).not.toHaveBeenCalled();
    expect(facilitatorCalls).toEqual([]);
    expect(await store.countInvoicesSince?.(0)).toBe(1);
    const challenge = decodePaymentRequired(response.headers.get(PAYMENT_REQUIRED_HEADER) as string);
    expect(challenge.error).toMatch(/amount/i);
  });

  it("rejects a wrong payTo, asset and network before payment", async () => {
    for (const overrides of [
      { payTo: "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7" },
      { asset: ROUTER },
      { network: "stellar:pubnet" },
      { scheme: "exact", extra: { areFeesSponsored: false } },
    ]) {
      const { middleware, handler, facilitatorCalls } = setup();
      const response = await middleware(paidExactRequest(exactProofHeader(overrides)));
      expect(response.status).toBe(402);
      expect(handler).not.toHaveBeenCalled();
      expect(facilitatorCalls).toEqual([]);
    }
  });

  it("fails closed when the facilitator says the payment is invalid", async () => {
    const { middleware, handler, facilitatorCalls } = setup({ facilitator: "verify-invalid" });
    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(402);
    expect(handler).not.toHaveBeenCalled();
    expect(facilitatorCalls).toEqual([
      "https://facilitator.example/supported",
      "https://facilitator.example/verify",
    ]);
    const challenge = decodePaymentRequired(response.headers.get(PAYMENT_REQUIRED_HEADER) as string);
    expect(challenge.error).toBe("bad signature");
  });

  it("fails closed when settlement fails", async () => {
    const { middleware, handler, facilitatorCalls } = setup({ facilitator: "settle-fail" });
    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(402);
    expect(handler).not.toHaveBeenCalled();
    expect(facilitatorCalls).toEqual([
      "https://facilitator.example/supported",
      "https://facilitator.example/verify",
      "https://facilitator.example/settle",
    ]);
    expect(response.headers.get(PAYMENT_RESPONSE_HEADER)).toBeNull();
  });

  it("fails closed when the facilitator cannot be reached", async () => {
    const { middleware, handler } = setup({ facilitator: "down" });
    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/facilitator unavailable/i) });
  });

  it("does not serve when the handler fails after settlement, and marks the invoice failed", async () => {
    const base = createMemoryInvoiceStore();
    const created: string[] = [];
    const middleware = withPassport(
      async () => {
        throw new Error("handler boom");
      },
      {
        price: "0.25",
        stellarAddress: SELLER,
        deployment: testDeployment,
        store: {
          ...base,
          createInvoice: async (invoice) => {
            created.push(invoice.id);
            await base.createInvoice(invoice);
          },
        },
        chain: { isPaid: async () => false, getPayment: async () => null },
        fetchImpl: (async (input: RequestInfo | URL) => {
          const url = String(input);
          if (url.endsWith("/supported")) {
            return jsonResponse({ kinds: [{ x402Version: 2, scheme: "exact", network: "stellar:testnet", extra: { areFeesSponsored: true } }] });
          }
          if (url.endsWith("/verify")) return jsonResponse({ isValid: true, payer: PAYER });
          return jsonResponse({ success: true, transaction: STELLAR_TX, network: "stellar:testnet", payer: PAYER });
        }) as unknown as typeof fetch,
      },
    );
    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(500);
    expect(response.headers.get(PAYMENT_RESPONSE_HEADER)).toBeTruthy();
    expect(created).toHaveLength(1);
    expect((await base.getInvoice(created[0] as string))?.status).toBe("failed");
  });

  it("can disable the exact option", async () => {
    const { middleware, facilitatorCalls } = setup({ x402Stellar: false });
    const challengeResponse = await middleware(new Request(URL_UNDER_TEST));
    const challenge = decodePaymentRequired(challengeResponse.headers.get(PAYMENT_REQUIRED_HEADER) as string);
    expect(challenge.accepts).toHaveLength(1);
    expect(challenge.accepts[0]?.scheme).toBe("passport");

    const exactResponse = await middleware(paidExactRequest());
    expect(exactResponse.status).toBe(402);
    expect(facilitatorCalls).toEqual([]);
  });

  it("rejects unknown proof schemes and decodes both known proof shapes", () => {
    expect(() => decodeAnyProof("not base64")).toThrow();
    expect(() => decodeAnyProof(encodeHeaderJson({ x402Version: 2, scheme: "bogus", payload: {} }))).toThrow();
    const decoded = decodeAnyProof(exactProofHeader());
    expect("accepted" in decoded && decoded.accepted.scheme).toBe("exact");
  });

  it("keeps the passport option first for existing clients", async () => {
    const { middleware } = setup();
    const response = await middleware(new Request(URL_UNDER_TEST));
    const challenge = decodePaymentRequired(response.headers.get(PAYMENT_REQUIRED_HEADER) as string);
    const first = challenge.accepts[0];
    expect(first?.scheme).toBe("passport");
    expect(first && "extra" in first && "stellarSettlement" in first.extra ? first.extra.stellarSettlement : null).toBe(SETTLEMENT);
  });
});
