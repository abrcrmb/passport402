/**
 * Hosted demo controls and rate limits. Pure functions, shared by the demo route,
 * the dashboard state route and unit tests.
 *
 * Rules (fixed by ARCHITECTURE.md):
 * - local host is always allowed; a public host needs HOSTED_DEMO=1
 * - one run at a time (lock)
 * - 20 s cooldown between runs
 * - DEMO_DAILY_RUNS (default 100) runs per UTC day
 * - DEMO_IP_DAILY_RUNS (default 3) runs per client address per UTC day
 * - pause with a clear message when the demo agent, ETH float or vault is low
 */
import { createHash } from "node:crypto";

export const DEMO_COOLDOWN_SECONDS = 20;
export const DEMO_PRICE6 = 250_000n;
export const DEMO_DAILY_RUNS_DEFAULT = 100;
export const DEMO_IP_DAILY_RUNS_DEFAULT = 3;
export const DEMO_RUN_LOCK_NAME = "demo_run";
/** Long enough to cover maxDuration (180 s) plus margin. */
export const DEMO_RUN_LOCK_TTL_SECONDS = 240;

export type DemoBlockReason =
  | "hosted_off"
  | "running"
  | "cooldown"
  | "daily_cap"
  | "ip_cap"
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
  /** Runs by this client today. Omit to skip the per-client cap. */
  ipRunsToday?: number;
  /** Per-client daily cap. Omit to skip the per-client cap. */
  ipDailyCap?: number;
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

/**
 * Hostname for the demo gate. A configured PUBLIC_URL is the only trusted
 * source; the request Host header is used only when PUBLIC_URL is empty.
 */
export function trustedHostnameOf(publicUrl: string, hostHeader: string): string {
  const configured = publicUrl.trim();
  if (configured) {
    try {
      return hostnameOf(new URL(configured).host);
    } catch {
      return "";
    }
  }
  return hostnameOf(hostHeader);
}

/**
 * Client IP from proxy headers. Empty when no header is present.
 *
 * Railway's public edge overwrites both headers and sets X-Real-IP to the
 * client address. Railway recommends X-Real-IP for rate limits because the
 * X-Forwarded-For chain has no fixed hop count. Read X-Real-IP first, then
 * the first X-Forwarded-For entry. A forged header does not survive the edge.
 */
export function clientIpOf(headers: Headers): string {
  const real = headers.get("x-real-ip");
  if (real) {
    const first = real.split(",")[0]?.trim();
    if (first) return first;
  }
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return "";
}

/** Stable, non-reversible key for a client IP. The raw IP is never stored. */
export function ipHashOf(ip: string, salt: string): string {
  return createHash("sha256").update(`${salt}:${ip}`).digest("hex");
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
 * header (curl, scripts) are allowed only when requireOrigin is false (local
 * runs). A hosted demo sets requireOrigin so every POST proves same-origin.
 */
export function isAllowedOrigin(
  originHeader: string | null,
  requestOrigin: string,
  publicUrl = "",
  requireOrigin = false,
): boolean {
  if (!originHeader) return !requireOrigin;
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
  if (input.ipDailyCap !== undefined && (input.ipRunsToday ?? 0) >= input.ipDailyCap) {
    return {
      ok: false,
      status: 429,
      reason: "ip_cap",
      error: "Demo paused: daily run limit reached for this client.",
    };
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
