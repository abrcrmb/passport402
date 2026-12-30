import { describe, expect, it, vi } from "vitest";
import {
  PAYMENT_REQUIRED_HEADER,
  PAYMENT_RESPONSE_HEADER,
  PAYMENT_SIGNATURE_HEADER,
  decodeHeaderJson,
  decodePaymentRequired,
  encodeHeaderJson,
  type ExactStellarProof,
} from "../challenge.ts";
import { createMemoryInvoiceStore } from "../db.ts";
import { withPassport } from "../seller.ts";
import {
  createExactStellarRequirement,
  createX402FacilitatorPool,
  X402FacilitatorError,
} from "../x402.ts";
import { SELLER, USDC_SAC, jsonResponse, testDeployment } from "./helpers.ts";

const URL_UNDER_TEST = "http://localhost/api/premium/asset-report";
const PRIMARY = "https://primary.example/facilitator";
const FALLBACK = "https://fallback.example/facilitator";
const PRIMARY_TX = "ab".repeat(32);
const FALLBACK_TX = "cd".repeat(32);
const PAYER = "GAIESLJF4JKF4HWHBI4QDTMGGHCTCSUIFILADTJISVOVV5TXJX2BASAO";
const SUPPORTED = {
  kinds: [
    {
      x402Version: 2,
      scheme: "exact",
      network: "stellar:testnet",
      extra: { areFeesSponsored: true },
    },
  ],
};

type FailureKind = "down" | "http-error" | "invalid-json" | "invalid" | "unsupported";

interface EndpointScenario {
  supported?: FailureKind;
  verify?: FailureKind;
  settle?: FailureKind;
}

interface Scenario {
  primary?: EndpointScenario;
  fallback?: EndpointScenario;
}

function makeRouter(scenario: Scenario = {}) {
  const calls: string[] = [];
  const requests: { url: string; headers: Headers }[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    requests.push({ url, headers: new Headers(init?.headers) });
    const base = url.startsWith(PRIMARY) ? PRIMARY : url.startsWith(FALLBACK) ? FALLBACK : null;
    if (!base) throw new Error(`unexpected fetch ${url}`);
    const cfg = base === PRIMARY ? (scenario.primary ?? {}) : (scenario.fallback ?? {});
    const path = url.slice(base.length);

    if (path === "/supported") {
      if (cfg.supported === "down") throw new Error("supported network down");
      if (cfg.supported === "http-error") return jsonResponse({ error: "upstream down" }, 503);
      if (cfg.supported === "invalid-json") return new Response("not json", { status: 200 });
      if (cfg.supported === "unsupported") {
        return jsonResponse({
          kinds: [
            {
              x402Version: 2,
              scheme: "exact",
              network: "stellar:pubnet",
              extra: { areFeesSponsored: true },
            },
          ],
        });
      }
      return jsonResponse(SUPPORTED);
    }

    if (path === "/verify") {
      if (cfg.verify === "down") throw new Error("verify network down");
      if (cfg.verify === "http-error") return jsonResponse({ error: "upstream down" }, 503);
      if (cfg.verify === "invalid-json") return new Response("not json", { status: 200 });
      if (cfg.verify === "invalid") {
        return jsonResponse({
          isValid: false,
          invalidReason: "invalid_exact_stellar_payload",
          invalidMessage: "bad signature",
        });
      }
      return jsonResponse({ isValid: true, payer: PAYER });
    }

    if (path === "/settle") {
      if (cfg.settle === "down") throw new Error("settle network down");
      if (cfg.settle === "http-error") return jsonResponse({ error: "upstream down" }, 503);
      if (cfg.settle === "invalid-json") return new Response("not json", { status: 200 });
      if (cfg.settle === "invalid") {
        return jsonResponse({
          success: false,
          errorReason: "settle_failed",
          errorMessage: "simulation failed",
          transaction: "",
          network: "stellar:testnet",
        });
      }
      return jsonResponse({
        success: true,
        transaction: base === PRIMARY ? PRIMARY_TX : FALLBACK_TX,
        network: "stellar:testnet",
        payer: PAYER,
      });
    }

    throw new Error(`unexpected path ${path}`);
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls, requests };
}

function exactAccept() {
  return {
    scheme: "exact",
    network: "stellar:testnet",
    amount: "2500000",
    asset: USDC_SAC,
    payTo: SELLER,
    maxTimeoutSeconds: 300,
    extra: { areFeesSponsored: true },
  };
}

function paidExactRequest(): Request {
  const header = encodeHeaderJson({
    x402Version: 2,
    resource: { url: URL_UNDER_TEST, description: "Stellar asset report", mimeType: "application/json" },
    accepted: exactAccept(),
    payload: { transaction: "AAAAAgAAAABtest" },
  });
  return new Request(URL_UNDER_TEST, {
    method: "GET",
    headers: { [PAYMENT_SIGNATURE_HEADER]: header },
  });
}

function setupSeller(
  scenario: Scenario = {},
  facilitatorOptions: { fallbackAuthHeader?: string } = {},
) {
  const router = makeRouter(scenario);
  const store = createMemoryInvoiceStore();
  const handler = vi.fn(async () => ({ status: 200, body: { report: "served" } }));
  const middleware = withPassport(handler, {
    price: "0.25",
    stellarAddress: SELLER,
    description: "Stellar asset report",
    mimeType: "application/json",
    deployment: testDeployment,
    store,
    chain: { isPaid: async () => false, getPayment: async () => null },
    now: () => 1_000_000,
    x402FacilitatorUrl: PRIMARY,
    x402FallbackFacilitatorUrl: FALLBACK,
    ...(facilitatorOptions.fallbackAuthHeader !== undefined
      ? { x402FallbackFacilitatorAuthHeader: facilitatorOptions.fallbackAuthHeader }
      : {}),
    fetchImpl: router.fetchImpl,
  });
  return { middleware, handler, store, calls: router.calls, requests: router.requests };
}

const requirement = createExactStellarRequirement({
  amount7: "2500000",
  stellarAsset: USDC_SAC,
  seller: SELLER,
});
const proof: ExactStellarProof = {
  x402Version: 2,
  accepted: requirement,
  payload: { transaction: "AAAAAgAAAABtest" },
};

describe("x402 facilitator health checks and failover", () => {
  it("checks /supported once, caches the healthy result, and reuses the primary", async () => {
    const { middleware, handler, calls } = setupSeller();

    expect((await middleware(paidExactRequest())).status).toBe(200);
    expect(calls).toEqual([
      `${PRIMARY}/supported`,
      `${PRIMARY}/verify`,
      `${PRIMARY}/settle`,
    ]);

    expect((await middleware(paidExactRequest())).status).toBe(200);
    expect(calls).toEqual([
      `${PRIMARY}/supported`,
      `${PRIMARY}/verify`,
      `${PRIMARY}/settle`,
      `${PRIMARY}/verify`,
      `${PRIMARY}/settle`,
    ]);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("skips a provider whose /supported check does not advertise sponsored exact stellar:testnet", async () => {
    const { middleware, handler, calls } = setupSeller({
      primary: { supported: "unsupported" },
    });

    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      `${PRIMARY}/supported`,
      `${FALLBACK}/supported`,
      `${FALLBACK}/verify`,
      `${FALLBACK}/settle`,
    ]);
    const settled = decodeHeaderJson(response.headers.get(PAYMENT_RESPONSE_HEADER) as string) as Record<string, unknown>;
    expect(settled.transaction).toBe(FALLBACK_TX);
  });

  it("fails over verify to the fallback when the primary /verify has a provider error", async () => {
    const { middleware, handler, calls } = setupSeller({
      primary: { verify: "http-error" },
    });

    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ report: "served" });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      `${PRIMARY}/supported`,
      `${PRIMARY}/verify`,
      `${FALLBACK}/supported`,
      `${FALLBACK}/verify`,
      `${FALLBACK}/settle`,
    ]);
    const settled = decodeHeaderJson(response.headers.get(PAYMENT_RESPONSE_HEADER) as string) as Record<string, unknown>;
    expect(settled).toMatchObject({
      success: true,
      transaction: FALLBACK_TX,
      network: "stellar:testnet",
      payer: PAYER,
    });
  });

  it("fails over settle after primary verify succeeds, re-verifying on the fallback first", async () => {
    const { middleware, handler, calls } = setupSeller({
      primary: { settle: "http-error" },
    });

    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      `${PRIMARY}/supported`,
      `${PRIMARY}/verify`,
      `${PRIMARY}/settle`,
      `${FALLBACK}/supported`,
      `${FALLBACK}/verify`,
      `${FALLBACK}/settle`,
    ]);
    const settled = decodeHeaderJson(response.headers.get(PAYMENT_RESPONSE_HEADER) as string) as Record<string, unknown>;
    expect(settled.transaction).toBe(FALLBACK_TX);
  });

  it("does not fail over when /verify returns a valid business rejection", async () => {
    const { middleware, handler, calls } = setupSeller({
      primary: { verify: "invalid" },
    });

    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(402);
    expect(handler).not.toHaveBeenCalled();
    expect(calls).toEqual([
      `${PRIMARY}/supported`,
      `${PRIMARY}/verify`,
    ]);
    const challenge = decodePaymentRequired(response.headers.get(PAYMENT_REQUIRED_HEADER) as string);
    expect(challenge.error).toBe("bad signature");
  });

  it("does not fail over when /settle returns a valid business rejection", async () => {
    const { middleware, handler, calls } = setupSeller({
      primary: { settle: "invalid" },
    });

    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(402);
    expect(handler).not.toHaveBeenCalled();
    expect(calls).toEqual([
      `${PRIMARY}/supported`,
      `${PRIMARY}/verify`,
      `${PRIMARY}/settle`,
    ]);
    const challenge = decodePaymentRequired(response.headers.get(PAYMENT_REQUIRED_HEADER) as string);
    expect(challenge.error).toBe("simulation failed");
  });

  it("fails closed with 503 when both providers fail verify", async () => {
    const { middleware, handler, calls } = setupSeller({
      primary: { verify: "down" },
      fallback: { verify: "down" },
    });

    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(503);
    expect(response.headers.get(PAYMENT_RESPONSE_HEADER)).toBeNull();
    expect(handler).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({
      error: "x402 facilitator unavailable; payment was not accepted",
    });
    expect(calls).toEqual([
      `${PRIMARY}/supported`,
      `${PRIMARY}/verify`,
      `${FALLBACK}/supported`,
      `${FALLBACK}/verify`,
    ]);
  });

  it("fails closed with 503 when both providers fail settle", async () => {
    const { middleware, handler, calls } = setupSeller({
      primary: { settle: "http-error" },
      fallback: { settle: "http-error" },
    });

    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(503);
    expect(response.headers.get(PAYMENT_RESPONSE_HEADER)).toBeNull();
    expect(handler).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({
      error: "x402 settlement unavailable; payment was not accepted",
    });
    expect(calls).toEqual([
      `${PRIMARY}/supported`,
      `${PRIMARY}/verify`,
      `${PRIMARY}/settle`,
      `${FALLBACK}/supported`,
      `${FALLBACK}/verify`,
      `${FALLBACK}/settle`,
    ]);
  });

  it("sends the fallback auth header only to the fallback facilitator", async () => {
    const secret = "fallback-secret-token";
    const { middleware, calls, requests } = setupSeller(
      {
        primary: { verify: "http-error" },
      },
      { fallbackAuthHeader: `Bearer ${secret}` },
    );

    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(200);
    expect(calls).toEqual([
      `${PRIMARY}/supported`,
      `${PRIMARY}/verify`,
      `${FALLBACK}/supported`,
      `${FALLBACK}/verify`,
      `${FALLBACK}/settle`,
    ]);
    for (const request of requests) {
      if (request.url.startsWith(PRIMARY)) {
        expect(request.headers.get("authorization")).toBeNull();
      } else {
        expect(request.headers.get("authorization")).toBe(`Bearer ${secret}`);
      }
    }
  });

  it("supports a full header line and env configuration without exposing the credential", async () => {
    vi.stubEnv("X402_FACILITATOR_FALLBACK_AUTH_HEADER", "X-API-Key: fallback-env-secret");
    try {
      const router = makeRouter({ primary: { verify: "down" } });
      const pool = createX402FacilitatorPool({
        url: PRIMARY,
        fallbackUrl: FALLBACK,
        fetchImpl: router.fetchImpl,
      });

      expect((await pool.verify({ proof, requirement })).isValid).toBe(true);
      expect(router.requests).toHaveLength(4);
      for (const request of router.requests) {
        if (request.url.startsWith(PRIMARY)) {
          expect(request.headers.get("x-api-key")).toBeNull();
          expect(request.headers.get("authorization")).toBeNull();
        } else {
          expect(request.headers.get("x-api-key")).toBe("fallback-env-secret");
        }
      }
      const status = JSON.stringify(pool.status());
      expect(status).not.toContain("fallback-env-secret");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("sends no auth header when the fallback auth variable is blank", async () => {
    vi.stubEnv("X402_FACILITATOR_FALLBACK_AUTH_HEADER", "   ");
    try {
      const router = makeRouter({ primary: { verify: "down" } });
      const pool = createX402FacilitatorPool({
        url: PRIMARY,
        fallbackUrl: FALLBACK,
        fetchImpl: router.fetchImpl,
      });

      expect((await pool.verify({ proof, requirement })).isValid).toBe(true);
      for (const request of router.requests) {
        expect(request.headers.get("authorization")).toBeNull();
        expect(request.headers.get("x-api-key")).toBeNull();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("rejects a fallback auth header with newline characters", () => {
    expect(() =>
      createX402FacilitatorPool({
        url: PRIMARY,
        fallbackUrl: FALLBACK,
        fallbackAuthHeader: "Bearer token\r\nX-Injected: yes",
      }),
    ).toThrow(/invalid characters/i);
  });

  it("ignores the fallback auth header when no fallback facilitator is set", () => {
    const pool = createX402FacilitatorPool({
      url: PRIMARY,
      fallbackUrl: "",
      fallbackAuthHeader: "Bearer token\r\nX-Injected: yes",
    });
    expect(pool.status().map((endpoint) => endpoint.role)).toEqual(["primary"]);
  });

  it("returns 503 if a settlement error is followed by an invalid fallback verify", async () => {
    const { middleware, handler } = setupSeller({
      primary: { settle: "http-error" },
      fallback: { verify: "invalid" },
    });

    const response = await middleware(paidExactRequest());
    expect(response.status).toBe(503);
    expect(response.headers.get(PAYMENT_RESPONSE_HEADER)).toBeNull();
    expect(handler).not.toHaveBeenCalled();
    expect(await response.json()).toMatchObject({
      error: "x402 settlement unavailable; payment was not accepted",
    });
  });
});

describe("x402 facilitator circuit breaker", () => {
  it("opens after consecutive provider failures, skips the primary, and closes after a half-open probe succeeds", async () => {
    const scenario: Scenario = { primary: { verify: "down" } };
    const router = makeRouter(scenario);
    let now = 10_000;
    const pool = createX402FacilitatorPool({
      url: PRIMARY,
      fallbackUrl: FALLBACK,
      fetchImpl: router.fetchImpl,
      failureThreshold: 2,
      cooldownMs: 1_000,
      healthCacheMs: 60_000,
      nowMs: () => now,
    });

    // 1st failure: primary stays closed, fallback serves the request.
    expect((await pool.verify({ proof, requirement })).isValid).toBe(true);
    expect(pool.status()[0]).toMatchObject({
      role: "primary",
      circuit: "closed",
      healthy: false,
      consecutiveFailures: 1,
      openUntilMs: null,
    });

    // 2nd failure: primary opens.
    expect((await pool.verify({ proof, requirement })).isValid).toBe(true);
    expect(pool.status()[0]).toMatchObject({
      circuit: "open",
      consecutiveFailures: 2,
      openUntilMs: 11_000,
    });

    // While open, the primary is skipped completely.
    const beforeSkip = router.calls.length;
    expect((await pool.verify({ proof, requirement })).isValid).toBe(true);
    expect(router.calls.slice(beforeSkip)).toEqual([`${FALLBACK}/verify`]);

    // After cooldown, one half-open probe runs /supported and /verify.
    now = 11_001;
    scenario.primary = {};
    const beforeProbe = router.calls.length;
    expect((await pool.verify({ proof, requirement })).isValid).toBe(true);
    expect(router.calls.slice(beforeProbe)).toEqual([
      `${PRIMARY}/supported`,
      `${PRIMARY}/verify`,
    ]);
    expect(pool.status()[0]).toMatchObject({
      circuit: "closed",
      healthy: true,
      consecutiveFailures: 0,
      openUntilMs: null,
      lastError: null,
    });
  });

  it("reopens the circuit when a half-open probe fails", async () => {
    const router = makeRouter({ primary: { verify: "down" } });
    let now = 20_000;
    const pool = createX402FacilitatorPool({
      url: PRIMARY,
      fallbackUrl: FALLBACK,
      fetchImpl: router.fetchImpl,
      failureThreshold: 1,
      cooldownMs: 2_000,
      healthCacheMs: 60_000,
      nowMs: () => now,
    });

    expect((await pool.verify({ proof, requirement })).isValid).toBe(true);
    expect(pool.status()[0]).toMatchObject({
      circuit: "open",
      consecutiveFailures: 1,
      openUntilMs: 22_000,
    });

    now = 22_001;
    expect((await pool.verify({ proof, requirement })).isValid).toBe(true);
    expect(pool.status()[0]).toMatchObject({
      circuit: "open",
      consecutiveFailures: 2,
      openUntilMs: 24_001,
      healthy: false,
    });

    // Still inside the new cooldown: primary is skipped again.
    now = 23_000;
    const beforeSkip = router.calls.length;
    expect((await pool.verify({ proof, requirement })).isValid).toBe(true);
    expect(router.calls.slice(beforeSkip)).toEqual([`${FALLBACK}/verify`]);
  });

  it("counts a failed health check as a provider failure and can open on it", async () => {
    const router = makeRouter({ primary: { supported: "http-error" } });
    const pool = createX402FacilitatorPool({
      url: PRIMARY,
      fallbackUrl: FALLBACK,
      fetchImpl: router.fetchImpl,
      failureThreshold: 1,
      cooldownMs: 5_000,
      nowMs: () => 30_000,
    });

    const result = await pool.verify({ proof, requirement });
    expect(result.isValid).toBe(true);
    expect(pool.status()[0]).toMatchObject({
      circuit: "open",
      healthy: false,
      consecutiveFailures: 1,
      openUntilMs: 35_000,
      lastError: expect.stringContaining("/supported failed"),
    });
    expect(router.calls).toEqual([
      `${PRIMARY}/supported`,
      `${FALLBACK}/supported`,
      `${FALLBACK}/verify`,
    ]);
  });

  it("reports all providers in cooldown as an error without calling fetch", async () => {
    const router = makeRouter({ primary: { verify: "down" }, fallback: { verify: "down" } });
    const pool = createX402FacilitatorPool({
      url: PRIMARY,
      fallbackUrl: FALLBACK,
      fetchImpl: router.fetchImpl,
      failureThreshold: 1,
      cooldownMs: 5_000,
      nowMs: () => 40_000,
    });

    await expect(pool.verify({ proof, requirement })).rejects.toBeInstanceOf(X402FacilitatorError);
    const callsAfterFailure = router.calls.length;
    await expect(pool.verify({ proof, requirement })).rejects.toThrow(/in cooldown/i);
    expect(router.calls).toHaveLength(callsAfterFailure);
  });
});
