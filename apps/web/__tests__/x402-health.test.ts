import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PRIMARY = "https://primary.example/facilitator";
const FALLBACK = "https://fallback.example/facilitator";
const SECRET = "fallback-secret-token";
const PAYER = "GAIESLJF4JKF4HWHBI4QDTMGGHCTCSUIFILADTJISVOVV5TXJX2BASAO";
const SELLER = "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26";
const USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const PEER = "0xd43e5404bbc4bec80dbaa679b433c345eacd7c12670edf172fb11688729851db";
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

vi.mock("viem", () => ({
  createPublicClient: () => ({ getBalance: async () => 1_000_000_000_000_000n }),
  http: () => ({}),
}));
vi.mock("viem/chains", () => ({ arbitrumSepolia: {} }));
vi.mock("viem/accounts", () => ({
  privateKeyToAccount: () => ({ address: `0x${"aa".repeat(20)}` }),
}));
vi.mock("@passport402/sdk/evm", () => ({
  readEthFloat: async () => 10_000_000_000_000_000n,
  readUsdcCollected: async () => 0n,
  readStellarPeer: async () => PEER,
  readUsdcBalance: async () => 1_000_000n,
}));
vi.mock("@passport402/sdk/stellar", () => ({
  createStellarReaderFromDeployment: () => ({
    vaultBalance: async () => 100_000_000n,
  }),
}));
vi.mock("@passport402/sdk/kms", () => ({
  createKmsEvmAccount: async () => ({ address: `0x${"cc".repeat(20)}` }),
}));
vi.mock("../lib/background-retry", () => ({
  readBackgroundRetryStatus: async () => ({
    enabled: true,
    configured: true,
    intervalMs: 60_000,
    windowSeconds: 900,
    maxAttempts: 5,
    maxPerSweep: 10,
    minSpacingSeconds: 20,
    lastSweep: null,
  }),
}));
vi.mock("../lib/retry-guard", () => ({
  getRetryBudgetSnapshot: async () => ({
    ok: true,
    configured: true,
    reason: null,
    message: null,
    maxFeeStroops: 20_000_000n,
    reserveStroops: 50_000_000n,
    dailySpendStroops: 50_000_000n,
    spentStroops: 0n,
    remainingSpendStroops: 50_000_000n,
    maxNextFeeStroops: 20_000_000n,
    attempts: 0,
    dailyMaxAttempts: 20,
    day: "2026-12-30",
  }),
  getRetryGuardConfig: () => ({
    maxFeeStroops: 20_000_000n,
    reserveStroops: 50_000_000n,
    dailySpendStroops: 50_000_000n,
    dailyMaxAttempts: 20,
  }),
}));
vi.mock("../lib/retry-executor", () => ({
  resolveRetryExecutorSigner: async () => ({
    ok: true,
    signer: { publicKey: "GBRD2R6C5RIMJGM5AFCZOBUFEVD5BBRF2DTMRJ2AZVLCG33G5YDDIU3J" },
  }),
}));
vi.mock("../lib/stellar-balance", () => ({
  readXlmBalance: async () => 100_000_000n,
}));
vi.mock("../lib/db", () => ({
  getInvoiceDb: () => ({
    listInvoices: async () => [],
    kvGet: async () => undefined,
    countDemoRunsSince: async () => 0,
    isLockHeld: async () => false,
  }),
}));

import type { ExactStellarProof } from "@passport402/sdk/challenge";
import { createExactStellarRequirement } from "@passport402/sdk/x402";
import { GET as healthGET } from "../app/api/health/route";
import { GET as dashboardGET } from "../app/api/dashboard/state/route";
import { getX402FacilitatorPool } from "../lib/x402";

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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("x402 facilitator health in API and dashboard", () => {
  const requests: { url: string; headers: Headers }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    requests.push({ url, headers: new Headers(init?.headers) });
    if (url === `${PRIMARY}/supported`) {
      return jsonResponse({ error: "primary down" }, 503);
    }
    if (url === `${FALLBACK}/supported`) {
      return jsonResponse(SUPPORTED);
    }
    if (url === `${FALLBACK}/verify`) {
      return jsonResponse({ isValid: true, payer: PAYER });
    }
    throw new Error(`unexpected fetch ${url}`);
  });

  beforeEach(() => {
    requests.length = 0;
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("DEMO_AGENT_PRIVATE_KEY", `0x${"bb".repeat(32)}`);
    vi.stubEnv("X402_FACILITATOR_URL", PRIMARY);
    vi.stubEnv("X402_FACILITATOR_FALLBACK_URL", FALLBACK);
    vi.stubEnv("X402_FACILITATOR_FALLBACK_AUTH_HEADER", `Bearer ${SECRET}`);
    (globalThis as { __passportX402FacilitatorPool?: unknown }).__passportX402FacilitatorPool = undefined;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    (globalThis as { __passportX402FacilitatorPool?: unknown }).__passportX402FacilitatorPool = undefined;
  });

  it("returns facilitator health and circuit state without new provider calls or credentials", async () => {
    const pool = getX402FacilitatorPool();
    expect((await pool.verify({ proof, requirement })).isValid).toBe(true);
    expect((await pool.verify({ proof, requirement })).isValid).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    for (const request of requests) {
      if (request.url.startsWith(PRIMARY)) {
        expect(request.headers.get("authorization")).toBeNull();
      } else {
        expect(request.headers.get("authorization")).toBe(`Bearer ${SECRET}`);
      }
    }

    const healthResponse = await healthGET();
    expect(healthResponse.status).toBe(200);
    expect(healthResponse.headers.get("cache-control")).toBe("no-store");
    const healthJson = (await healthResponse.json()) as {
      x402Facilitator: { endpoints: Record<string, unknown>[] };
    };
    expect(healthJson.x402Facilitator.endpoints).toEqual([
      {
        url: PRIMARY,
        role: "primary",
        circuit: "open",
        healthy: false,
        consecutiveFailures: 2,
        lastCheckedAtMs: expect.any(Number),
        openUntilMs: expect.any(Number),
        lastError: expect.stringContaining("/supported failed"),
      },
      {
        url: FALLBACK,
        role: "fallback",
        circuit: "closed",
        healthy: true,
        consecutiveFailures: 0,
        lastCheckedAtMs: expect.any(Number),
        openUntilMs: null,
        lastError: null,
      },
    ]);
    expect(JSON.stringify(healthJson)).not.toContain(SECRET);

    const dashboardResponse = await dashboardGET(
      new Request("http://localhost:3000/api/dashboard/state", {
        headers: { host: "localhost:3000" },
      }),
    );
    expect(dashboardResponse.status).toBe(200);
    const dashboardJson = (await dashboardResponse.json()) as {
      health: { x402Facilitator: unknown };
    };
    expect(dashboardJson.health.x402Facilitator).toEqual(healthJson.x402Facilitator);
    expect(JSON.stringify(dashboardJson)).not.toContain(SECRET);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});
