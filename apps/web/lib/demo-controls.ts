/**
 * Hosted demo controls and rate limits. Pure functions, shared by the demo route,
 * the dashboard state route and unit tests.
 *
 * Rules (fixed by ARCHITECTURE.md):
 * - local host is always allowed; a public host needs HOSTED_DEMO=1
 * - one run at a time (lock)
 * - 20 s cooldown between runs
 * - DEMO_DAILY_RUNS (default 100) runs per UTC day
 * - pause with a clear message when the demo agent, ETH float or vault is low
 */

export const DEMO_COOLDOWN_SECONDS = 20;
export const DEMO_PRICE6 = 250_000n;
export const DEMO_DAILY_RUNS_DEFAULT = 100;

export type DemoBlockReason =
  | "hosted_off"
  | "running"
  | "cooldown"
  | "daily_cap"
  | "not_configured"
  | "low_funds"
  | "low_float"
  | "low_vault";

export interface DemoGateInput {
  hostname: string;
  hostedDemo: boolean;
  running: boolean;
  now: number;
  lastRunAt: number;
  runsToday: number;
  dailyCap: number;
  agentConfigured: boolean;
  agentFundsOk: boolean;
  ethFloatOk: boolean;
  vault7: bigint;
  price7: bigint;
}

export type DemoGateResult =
  | { ok: true }
  | { ok: false; status: number; error: string; reason: DemoBlockReason; retryAfter?: number };

export function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "[::1]"
  );
}

export function hostnameOf(hostHeader: string): string {
  if (hostHeader.startsWith("[")) {
    const end = hostHeader.indexOf("]");
    return end >= 0 ? hostHeader.slice(0, end + 1) : hostHeader;
  }
  return hostHeader.split(":")[0] ?? "";
}

/** Public origin of this request from proxy headers. Falls back to the URL origin. */
export function requestOriginOf(headers: Headers, fallbackUrl: string): string {
  const fallback = new URL(fallbackUrl);
  const hostHeader = headers.get("host") || fallback.host;
  const proto = headers.get("x-forwarded-proto") || fallback.protocol.replace(":", "");
  return `${proto}://${hostHeader}`;
}

/**
 * Mutating POSTs from browsers must come from this site. Requests with no Origin
 * header (curl, scripts) are allowed; the rate limits still apply.
 */
export function isAllowedOrigin(originHeader: string | null, requestOrigin: string, publicUrl = ""): boolean {
  if (!originHeader) return true;
  try {
    const origin = new URL(originHeader).origin;
    if (origin === new URL(requestOrigin).origin) return true;
    if (publicUrl && origin === new URL(publicUrl).origin) return true;
    return false;
  } catch {
    return false;
  }
}

export function dayStartUtc(nowSeconds: number): number {
  const date = new Date(nowSeconds * 1000);
  return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 1000);
}

export function cooldownRemaining(
  now: number,
  lastRunAt: number,
  cooldownSeconds: number = DEMO_COOLDOWN_SECONDS,
): number {
  if (!lastRunAt) return 0;
  return Math.max(0, cooldownSeconds - Math.max(0, now - lastRunAt));
}

export function evaluateDemoGate(input: DemoGateInput): DemoGateResult {
  if (!isLocalHostname(input.hostname) && !input.hostedDemo) {
    return { ok: false, status: 403, reason: "hosted_off", error: "The demo button is disabled on this host." };
  }
  if (input.running) {
    return { ok: false, status: 409, reason: "running", error: "A demo run is already in progress." };
  }
  const wait = cooldownRemaining(input.now, input.lastRunAt);
  if (wait > 0) {
    return {
      ok: false,
      status: 429,
      reason: "cooldown",
      error: `Cooldown: wait ${wait} s.`,
      retryAfter: wait,
    };
  }
  if (input.runsToday >= input.dailyCap) {
    return { ok: false, status: 429, reason: "daily_cap", error: "Demo paused: daily run limit reached." };
  }
  if (!input.agentConfigured) {
    return { ok: false, status: 503, reason: "not_configured", error: "Demo paused: demo agent key is not set." };
  }
  if (!input.agentFundsOk) {
    return {
      ok: false,
      status: 503,
      reason: "low_funds",
      error: "Demo paused: low test funds. The demo agent needs test ETH and 0.25 test USDC.",
    };
  }
  if (!input.ethFloatOk) {
    return { ok: false, status: 503, reason: "low_float", error: "Demo paused: router ETH float is low." };
  }
  if (input.vault7 < input.price7) {
    return { ok: false, status: 503, reason: "low_vault", error: "Demo paused: settlement vault USDC is low." };
  }
  return { ok: true };
}
