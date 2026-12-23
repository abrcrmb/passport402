import { describe, expect, it } from "vitest";
import {
  DEMO_COOLDOWN_SECONDS,
  clientIpOf,
  cooldownRemaining,
  dayStartUtc,
  evaluateDemoGate,
  hostnameOf,
  ipHashOf,
  isAllowedOrigin,
  isLocalHostname,
  requestOriginOf,
  trustedHostnameOf,
  type DemoGateInput,
} from "../lib/demo-controls";

const NOW = 1_800_000_000;

function okInput(overrides: Partial<DemoGateInput> = {}): DemoGateInput {
  return {
    hostname: "passport402-demo.fly.dev",
    hostedDemo: true,
    running: false,
    now: NOW,
    lastRunAt: 0,
    runsToday: 0,
    dailyCap: 100,
    agentConfigured: true,
    agentFundsOk: true,
    ethFloatOk: true,
    vault7: 100_000_000n,
    price7: 2_500_000n,
    ...overrides,
  };
}

describe("hosted demo gate", () => {
  it("allows a funded run on a hosted host with HOSTED_DEMO=1", () => {
    expect(evaluateDemoGate(okInput())).toEqual({ ok: true });
  });

  it("blocks a public host when HOSTED_DEMO is off, but allows localhost", () => {
    const off = evaluateDemoGate(okInput({ hostedDemo: false }));
    expect(off).toMatchObject({ ok: false, status: 403, reason: "hosted_off" });
    expect(evaluateDemoGate(okInput({ hostedDemo: false, hostname: "localhost" }))).toEqual({ ok: true });
    expect(evaluateDemoGate(okInput({ hostedDemo: false, hostname: "127.0.0.1" }))).toEqual({ ok: true });
  });

  it("allows one run at a time", () => {
    const result = evaluateDemoGate(okInput({ running: true }));
    expect(result).toMatchObject({ ok: false, status: 409, reason: "running" });
  });

  it("enforces the 20 s cooldown and returns the remaining seconds", () => {
    const blocked = evaluateDemoGate(okInput({ lastRunAt: NOW - 5 }));
    expect(blocked).toMatchObject({
      ok: false,
      status: 429,
      reason: "cooldown",
      error: `Cooldown: wait ${DEMO_COOLDOWN_SECONDS - 5} s.`,
      retryAfter: DEMO_COOLDOWN_SECONDS - 5,
    });
    expect(evaluateDemoGate(okInput({ lastRunAt: NOW - DEMO_COOLDOWN_SECONDS }))).toEqual({ ok: true });
    expect(cooldownRemaining(NOW, 0)).toBe(0);
    expect(cooldownRemaining(NOW, NOW - 100)).toBe(0);
  });

  it("enforces the daily cap", () => {
    const result = evaluateDemoGate(okInput({ runsToday: 100, dailyCap: 100 }));
    expect(result).toMatchObject({ ok: false, status: 429, reason: "daily_cap" });
    expect(evaluateDemoGate(okInput({ runsToday: 99, dailyCap: 100 }))).toEqual({ ok: true });
  });

  it("caps runs per client address", () => {
    expect(evaluateDemoGate(okInput({ ipRunsToday: 3, ipDailyCap: 3 }))).toMatchObject({
      ok: false,
      status: 429,
      reason: "ip_cap",
    });
    expect(evaluateDemoGate(okInput({ ipRunsToday: 2, ipDailyCap: 3 }))).toEqual({ ok: true });
    expect(evaluateDemoGate(okInput())).toEqual({ ok: true });
  });

  it("pauses with clear messages when the key, agent funds, float or vault are low", () => {
    expect(evaluateDemoGate(okInput({ agentConfigured: false }))).toMatchObject({
      ok: false,
      status: 503,
      reason: "not_configured",
    });
    expect(evaluateDemoGate(okInput({ agentFundsOk: false }))).toMatchObject({
      ok: false,
      status: 503,
      reason: "low_funds",
      error: expect.stringContaining("low test funds"),
    });
    expect(evaluateDemoGate(okInput({ ethFloatOk: false }))).toMatchObject({
      ok: false,
      status: 503,
      reason: "low_float",
    });
    expect(evaluateDemoGate(okInput({ vault7: 2_499_999n }))).toMatchObject({
      ok: false,
      status: 503,
      reason: "low_vault",
    });
    expect(evaluateDemoGate(okInput({ vault7: 2_500_000n }))).toEqual({ ok: true });
  });

  it("uses UTC midnight for the daily count", () => {
    const start = dayStartUtc(NOW);
    expect(start % 86_400).toBe(0);
    expect(Math.floor(NOW / 86_400) * 86_400).toBe(start);
    expect(dayStartUtc(start + 86_399)).toBe(start);
    expect(dayStartUtc(start + 86_400)).toBe(start + 86_400);
  });
});

describe("request helpers", () => {
  it("parses host names with ports and IPv6", () => {
    expect(hostnameOf("passport402-demo.fly.dev")).toBe("passport402-demo.fly.dev");
    expect(hostnameOf("localhost:3000")).toBe("localhost");
    expect(hostnameOf("[::1]:3000")).toBe("[::1]");
    expect(isLocalHostname("localhost")).toBe(true);
    expect(isLocalHostname("passport402-demo.fly.dev")).toBe(false);
  });

  it("reads the public origin from proxy headers", () => {
    const headers = new Headers({ host: "passport402-demo.fly.dev", "x-forwarded-proto": "https" });
    expect(requestOriginOf(headers, "http://127.0.0.1:3000/api/demo/run")).toBe(
      "https://passport402-demo.fly.dev",
    );
  });

  it("blocks cross-origin browser POSTs and allows same-origin or script calls", () => {
    expect(isAllowedOrigin(null, "https://passport402-demo.fly.dev")).toBe(true);
    expect(isAllowedOrigin("https://passport402-demo.fly.dev", "https://passport402-demo.fly.dev")).toBe(true);
    expect(isAllowedOrigin("https://evil.example", "https://passport402-demo.fly.dev")).toBe(false);
    expect(
      isAllowedOrigin(
        "https://passport402-demo.fly.dev",
        "http://internal:3000",
        "https://passport402-demo.fly.dev",
      ),
    ).toBe(true);
    expect(isAllowedOrigin("not a url", "https://passport402-demo.fly.dev")).toBe(false);
  });

  it("uses PUBLIC_URL for the gate host instead of the Host header", () => {
    expect(trustedHostnameOf("https://web-production-809eb8a8.up.railway.app", "localhost:3000")).toBe(
      "web-production-809eb8a8.up.railway.app",
    );
    expect(trustedHostnameOf("", "localhost:3000")).toBe("localhost");
  });

  it("requires an Origin header when the demo is hosted", () => {
    expect(isAllowedOrigin(null, "https://passport402-demo.fly.dev", "", true)).toBe(false);
    expect(
      isAllowedOrigin("https://passport402-demo.fly.dev", "https://passport402-demo.fly.dev", "", true),
    ).toBe(true);
    expect(isAllowedOrigin("https://evil.example", "https://passport402-demo.fly.dev", "", true)).toBe(false);
  });

  it("reads the client IP and stores only a hash", () => {
    expect(clientIpOf(new Headers({ "x-forwarded-for": "198.51.100.7, 10.0.0.1" }))).toBe("198.51.100.7");
    expect(clientIpOf(new Headers({ "x-real-ip": "198.51.100.7" }))).toBe("198.51.100.7");
    expect(clientIpOf(new Headers())).toBe("");
    const hash = ipHashOf("198.51.100.7", "salt");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain("198.51.100.7");
  });

  it("uses the edge X-Real-IP over a spoofed X-Forwarded-For so the per-client cap holds", () => {
    // Railway's edge sets X-Real-IP and overwrites X-Forwarded-For. A caller
    // that sends a forged X-Forwarded-For still gets the edge-set address.
    const first = clientIpOf(
      new Headers({
        "x-real-ip": "198.51.100.7",
        "x-forwarded-for": "203.0.113.7, 10.0.0.1",
      }),
    );
    const second = clientIpOf(
      new Headers({
        "x-real-ip": "198.51.100.7",
        "x-forwarded-for": "192.0.2.99, 10.0.0.1",
      }),
    );
    expect(first).toBe("198.51.100.7");
    expect(second).toBe("198.51.100.7");
    const salt = "https://web-production-809eb8a8.up.railway.app";
    expect(ipHashOf(first, salt)).toBe(ipHashOf(second, salt));

    // The same client hits its cap on the third run, whatever X-Forwarded-For says.
    const gate = evaluateDemoGate(okInput({ ipRunsToday: 2, ipDailyCap: 3 }));
    expect(gate).toEqual({ ok: true });
    const capped = evaluateDemoGate(okInput({ ipRunsToday: 3, ipDailyCap: 3 }));
    expect(capped).toMatchObject({ ok: false, status: 429, reason: "ip_cap" });
  });
});
