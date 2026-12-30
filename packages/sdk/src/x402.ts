/**
 * Standard x402 Stellar `exact` scheme helpers.
 *
 * The seller offers the standard `exact` option next to the custom `passport`
 * option. A standard x402 client (for example `@x402/fetch` + `@x402/stellar`)
 * signs a Soroban USDC transfer authorization. The seller verifies and settles
 * it through an x402 facilitator (`/supported`, `/verify`, `/settle`) and
 * serves only after settlement succeeds. Fail closed on every error.
 *
 * A second facilitator can be configured for failover. Before each provider is
 * used, its `/supported` health check must confirm `exact` on
 * `stellar:testnet` with sponsored fees. Repeated provider errors open a
 * per-provider circuit breaker; after a cooldown, one half-open probe decides
 * whether to close or reopen the circuit.
 */
import {
  EXACT_SCHEME,
  STELLAR_TESTNET_NETWORK,
  type ExactStellarAccept,
  type ExactStellarProof,
} from "./challenge.ts";

export const DEFAULT_X402_FACILITATOR_URL = "https://x402.org/facilitator";
export const DEFAULT_X402_HEALTH_TIMEOUT_MS = 5_000;
export const DEFAULT_X402_HEALTH_CACHE_MS = 30_000;
export const DEFAULT_X402_FAILURE_THRESHOLD = 2;
export const DEFAULT_X402_COOLDOWN_MS = 30_000;
export const DEFAULT_X402_REQUEST_TIMEOUT_MS = 30_000;

export type X402FacilitatorStage = "supported" | "verify" | "settle";
export type X402CircuitState = "closed" | "open" | "half_open";

export interface X402FacilitatorOptions {
  /** Primary facilitator base URL. Default: X402_FACILITATOR_URL or https://x402.org/facilitator. */
  url?: string;
  /** Secondary facilitator base URL. Default: X402_FACILITATOR_FALLBACK_URL, or disabled when unset. */
  fallbackUrl?: string;
  /**
   * Optional auth header for the secondary facilitator only. Accepts a full
   * "Name: Value" header line or a bare value sent as `Authorization`.
   * Default: X402_FACILITATOR_FALLBACK_AUTH_HEADER, or disabled when unset.
   * Never logged or returned by status().
   */
  fallbackAuthHeader?: string;
  /** Injected fetch for tests. Default: globalThis.fetch. */
  fetchImpl?: typeof fetch;
  /** Verify/settle request timeout in milliseconds. Default: 30000. */
  timeoutMs?: number;
  /** `/supported` health check timeout in milliseconds. Default: 5000. */
  healthTimeoutMs?: number;
  /** How long a successful `/supported` check stays fresh. Default: 30000. */
  healthCacheMs?: number;
  /** Consecutive provider failures before the circuit opens. Default: 2. */
  failureThreshold?: number;
  /** Time an open circuit waits before one half-open probe. Default: 30000. */
  cooldownMs?: number;
  /** Injected clock in milliseconds for tests. Default: Date.now. */
  nowMs?: () => number;
}

export interface X402FacilitatorHealth {
  url: string;
  role: "primary" | "fallback";
  circuit: X402CircuitState;
  healthy: boolean | null;
  consecutiveFailures: number;
  lastCheckedAtMs: number | null;
  openUntilMs: number | null;
  lastError: string | null;
}

export interface X402VerifyResponse {
  isValid: boolean;
  invalidReason?: string;
  invalidMessage?: string;
  payer?: string;
}

export interface X402SettleResponse {
  success: boolean;
  errorReason?: string;
  errorMessage?: string;
  transaction: string;
  network: string;
  payer?: string;
}

export interface X402ExactFlowResult {
  verified: X402VerifyResponse;
  settled: X402SettleResponse | null;
  facilitator: string;
}

export class X402FacilitatorError extends Error {
  readonly stage?: X402FacilitatorStage;

  constructor(message: string, stage?: X402FacilitatorStage) {
    super(message);
    this.name = "X402FacilitatorError";
    this.stage = stage;
  }
}

type FacilitatorAuthHeader = { name: string; value: string };

interface EndpointState {
  url: string;
  role: "primary" | "fallback";
  authHeader: FacilitatorAuthHeader | null;
  circuit: X402CircuitState;
  consecutiveFailures: number;
  lastHealthyAtMs: number | null;
  lastCheckedAtMs: number | null;
  lastHealthOk: boolean | null;
  openUntilMs: number | null;
  halfOpenInFlight: boolean;
  lastError: string | null;
}

function positiveNumber(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function nonNegativeNumber(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function normalizeUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

function parseAuthHeader(value: string): FacilitatorAuthHeader | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/[\r\n]/.test(trimmed)) {
    throw new X402FacilitatorError("x402 facilitator auth header contains invalid characters.");
  }
  const separator = trimmed.indexOf(":");
  if (separator === -1) {
    return { name: "authorization", value: trimmed };
  }
  const name = trimmed.slice(0, separator).trim();
  const headerValue = trimmed.slice(separator + 1).trim();
  if (!HEADER_NAME_PATTERN.test(name) || !headerValue) {
    throw new X402FacilitatorError(
      "x402 facilitator auth header must be a valid \"Name: Value\" header or an Authorization value.",
    );
  }
  return { name: name.toLowerCase(), value: headerValue };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function stageForPath(path: "/verify" | "/settle"): X402FacilitatorStage {
  return path === "/verify" ? "verify" : "settle";
}

async function postFacilitator(
  baseUrl: string,
  path: "/verify" | "/settle",
  body: unknown,
  fetchImpl: typeof fetch | undefined,
  timeoutMs: number,
  authHeader: FacilitatorAuthHeader | null,
): Promise<Record<string, unknown>> {
  const stage = stageForPath(path);
  const doFetch = fetchImpl ?? globalThis.fetch;
  if (!doFetch) {
    throw new X402FacilitatorError("No fetch implementation available for the x402 facilitator.", stage);
  }
  let response: Response;
  try {
    response = await doFetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authHeader ? { [authHeader.name]: authHeader.value } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new X402FacilitatorError(`x402 facilitator ${path} request failed: ${errorMessage(error)}`, stage);
  }
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw new X402FacilitatorError(`x402 facilitator ${path} response read failed: ${errorMessage(error)}`, stage);
  }
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    throw new X402FacilitatorError(
      `x402 facilitator ${path} returned invalid JSON (HTTP ${response.status}).`,
      stage,
    );
  }
  const record = asRecord(parsed);
  if (!record) {
    throw new X402FacilitatorError(
      `x402 facilitator ${path} returned a non-object response (HTTP ${response.status}).`,
      stage,
    );
  }
  if (!response.ok) {
    // Well-formed failure bodies still let the caller fail closed with the reason.
    if (
      (path === "/verify" && typeof record.isValid === "boolean") ||
      (path === "/settle" && typeof record.success === "boolean")
    ) {
      return record;
    }
    throw new X402FacilitatorError(
      `x402 facilitator ${path} failed (HTTP ${response.status}): ${
        optionalString(record.errorMessage) ?? optionalString(record.error) ?? "unknown error"
      }`,
      stage,
    );
  }
  return record;
}

function parseVerifyResponse(record: Record<string, unknown>): X402VerifyResponse {
  if (typeof record.isValid !== "boolean") {
    throw new X402FacilitatorError("x402 facilitator /verify response is missing isValid.", "verify");
  }
  return {
    isValid: record.isValid,
    ...(optionalString(record.invalidReason) ? { invalidReason: optionalString(record.invalidReason) } : {}),
    ...(optionalString(record.invalidMessage) ? { invalidMessage: optionalString(record.invalidMessage) } : {}),
    ...(optionalString(record.payer) ? { payer: optionalString(record.payer) } : {}),
  };
}

function parseSettleResponse(record: Record<string, unknown>): X402SettleResponse {
  if (typeof record.success !== "boolean") {
    throw new X402FacilitatorError("x402 facilitator /settle response is missing success.", "settle");
  }
  return {
    success: record.success,
    ...(optionalString(record.errorReason) ? { errorReason: optionalString(record.errorReason) } : {}),
    ...(optionalString(record.errorMessage) ? { errorMessage: optionalString(record.errorMessage) } : {}),
    transaction: typeof record.transaction === "string" ? record.transaction : "",
    network: typeof record.network === "string" ? record.network : "",
    ...(optionalString(record.payer) ? { payer: optionalString(record.payer) } : {}),
  };
}

export class X402FacilitatorPool {
  private readonly endpoints: EndpointState[];
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly timeoutMs: number;
  private readonly healthTimeoutMs: number;
  private readonly healthCacheMs: number;
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly nowMs: () => number;

  constructor(options: X402FacilitatorOptions = {}) {
    const primaryUrl = normalizeUrl(
      options.url ?? process.env.X402_FACILITATOR_URL ?? DEFAULT_X402_FACILITATOR_URL,
    );
    if (!primaryUrl) throw new X402FacilitatorError("x402 facilitator URL is empty.");
    const rawFallback =
      options.fallbackUrl !== undefined
        ? options.fallbackUrl
        : (process.env.X402_FACILITATOR_FALLBACK_URL ?? "");
    const fallbackUrl = normalizeUrl(rawFallback);
    const rawFallbackAuthHeader =
      options.fallbackAuthHeader !== undefined
        ? options.fallbackAuthHeader
        : (process.env.X402_FACILITATOR_FALLBACK_AUTH_HEADER ?? "");
    const hasFallback = Boolean(fallbackUrl) && fallbackUrl !== primaryUrl;
    // Parse only when failover is active so an unused value cannot break the primary path.
    const fallbackAuthHeader = hasFallback ? parseAuthHeader(rawFallbackAuthHeader) : null;
    const configured: { url: string; role: "primary" | "fallback"; authHeader: FacilitatorAuthHeader | null }[] = [
      { url: primaryUrl, role: "primary", authHeader: null },
    ];
    if (hasFallback) {
      configured.push({ url: fallbackUrl, role: "fallback", authHeader: fallbackAuthHeader });
    }
    this.endpoints = configured.map((endpoint) => ({
      ...endpoint,
      circuit: "closed",
      consecutiveFailures: 0,
      lastHealthyAtMs: null,
      lastCheckedAtMs: null,
      lastHealthOk: null,
      openUntilMs: null,
      halfOpenInFlight: false,
      lastError: null,
    }));
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs = positiveNumber(options.timeoutMs, DEFAULT_X402_REQUEST_TIMEOUT_MS);
    this.healthTimeoutMs = positiveNumber(options.healthTimeoutMs, DEFAULT_X402_HEALTH_TIMEOUT_MS);
    this.healthCacheMs = nonNegativeNumber(options.healthCacheMs, DEFAULT_X402_HEALTH_CACHE_MS);
    this.failureThreshold = Math.max(
      1,
      Math.floor(positiveNumber(options.failureThreshold, DEFAULT_X402_FAILURE_THRESHOLD)),
    );
    this.cooldownMs = nonNegativeNumber(options.cooldownMs, DEFAULT_X402_COOLDOWN_MS);
    this.nowMs = options.nowMs ?? (() => Date.now());
  }

  /** Current provider health and circuit state. Never includes credentials. */
  status(): X402FacilitatorHealth[] {
    return this.endpoints.map((endpoint) => ({
      url: endpoint.url,
      role: endpoint.role,
      circuit: endpoint.circuit,
      healthy: endpoint.lastHealthOk,
      consecutiveFailures: endpoint.consecutiveFailures,
      lastCheckedAtMs: endpoint.lastCheckedAtMs,
      openUntilMs: endpoint.openUntilMs,
      lastError: endpoint.lastError,
    }));
  }

  private canAttempt(endpoint: EndpointState): boolean {
    const now = this.nowMs();
    if (endpoint.circuit === "open") {
      if (endpoint.openUntilMs !== null && now < endpoint.openUntilMs) return false;
      endpoint.circuit = "half_open";
      endpoint.halfOpenInFlight = true;
      return true;
    }
    if (endpoint.circuit === "half_open") {
      if (endpoint.halfOpenInFlight) return false;
      endpoint.halfOpenInFlight = true;
      return true;
    }
    return true;
  }

  private recordSuccess(endpoint: EndpointState): void {
    const now = this.nowMs();
    endpoint.circuit = "closed";
    endpoint.consecutiveFailures = 0;
    endpoint.openUntilMs = null;
    endpoint.halfOpenInFlight = false;
    endpoint.lastHealthyAtMs = now;
    endpoint.lastCheckedAtMs = now;
    endpoint.lastHealthOk = true;
    endpoint.lastError = null;
  }

  private recordFailure(endpoint: EndpointState, error: unknown): void {
    const now = this.nowMs();
    endpoint.consecutiveFailures += 1;
    endpoint.lastCheckedAtMs = now;
    endpoint.lastHealthOk = false;
    endpoint.lastHealthyAtMs = null;
    endpoint.lastError = errorMessage(error);
    endpoint.halfOpenInFlight = false;
    if (endpoint.circuit === "half_open" || endpoint.consecutiveFailures >= this.failureThreshold) {
      endpoint.circuit = "open";
      endpoint.openUntilMs = now + this.cooldownMs;
    }
  }

  private async ensureHealthy(endpoint: EndpointState): Promise<void> {
    const now = this.nowMs();
    if (
      endpoint.circuit === "closed" &&
      endpoint.lastHealthyAtMs !== null &&
      now - endpoint.lastHealthyAtMs < this.healthCacheMs
    ) {
      return;
    }
    const doFetch = this.fetchImpl ?? globalThis.fetch;
    if (!doFetch) {
      throw new X402FacilitatorError("No fetch implementation available for the x402 facilitator.", "supported");
    }
    endpoint.lastCheckedAtMs = now;
    let response: Response;
    try {
      response = await doFetch(`${endpoint.url}/supported`, {
        method: "GET",
        headers: {
          accept: "application/json",
          ...(endpoint.authHeader ? { [endpoint.authHeader.name]: endpoint.authHeader.value } : {}),
        },
        signal: AbortSignal.timeout(this.healthTimeoutMs),
      });
    } catch (error) {
      throw new X402FacilitatorError(
        `x402 facilitator /supported request failed: ${errorMessage(error)}`,
        "supported",
      );
    }
    let text: string;
    try {
      text = await response.text();
    } catch (error) {
      throw new X402FacilitatorError(
        `x402 facilitator /supported response read failed: ${errorMessage(error)}`,
        "supported",
      );
    }
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      throw new X402FacilitatorError(
        `x402 facilitator /supported returned invalid JSON (HTTP ${response.status}).`,
        "supported",
      );
    }
    const record = asRecord(parsed);
    if (!record) {
      throw new X402FacilitatorError(
        `x402 facilitator /supported returned a non-object response (HTTP ${response.status}).`,
        "supported",
      );
    }
    if (!response.ok) {
      throw new X402FacilitatorError(
        `x402 facilitator /supported failed (HTTP ${response.status}): ${
          optionalString(record.errorMessage) ?? optionalString(record.error) ?? "unknown error"
        }`,
        "supported",
      );
    }
    const kinds = Array.isArray(record.kinds) ? record.kinds : [];
    const supportsExact = kinds.some((kind) => {
      const value = asRecord(kind);
      if (!value) return false;
      const extra = asRecord(value.extra);
      return (
        value.x402Version === 2 &&
        value.scheme === EXACT_SCHEME &&
        value.network === STELLAR_TESTNET_NETWORK &&
        extra?.areFeesSponsored === true
      );
    });
    if (!supportsExact) {
      throw new X402FacilitatorError(
        "x402 facilitator /supported does not advertise exact stellar:testnet with sponsored fees.",
        "supported",
      );
    }
    endpoint.lastHealthyAtMs = now;
    endpoint.lastHealthOk = true;
    endpoint.lastError = null;
  }

  private async invoke<T>(
    endpoint: EndpointState,
    path: "/verify" | "/settle",
    body: unknown,
    parse: (record: Record<string, unknown>) => T,
  ): Promise<T> {
    await this.ensureHealthy(endpoint);
    const record = await postFacilitator(
      endpoint.url,
      path,
      body,
      this.fetchImpl,
      this.timeoutMs,
      endpoint.authHeader,
    );
    const value = parse(record);
    this.recordSuccess(endpoint);
    return value;
  }

  private async runWithFailover<T>(
    path: "/verify" | "/settle",
    body: unknown,
    parse: (record: Record<string, unknown>) => T,
  ): Promise<T> {
    const failures: string[] = [];
    let attempted = false;
    for (const endpoint of this.endpoints) {
      if (!this.canAttempt(endpoint)) continue;
      attempted = true;
      try {
        return await this.invoke(endpoint, path, body, parse);
      } catch (error) {
        this.recordFailure(endpoint, error);
        failures.push(`${endpoint.role} ${endpoint.url}: ${errorMessage(error)}`);
      }
    }
    if (failures.length === 0) {
      throw new X402FacilitatorError("all x402 facilitators are in cooldown.", stageForPath(path));
    }
    throw new X402FacilitatorError(
      `all x402 facilitators failed: ${failures.join("; ")}`,
      attempted ? stageForPath(path) : "supported",
    );
  }

  /** Verify with failover. Invalid-payment results fail closed without trying another provider. */
  async verify(input: {
    proof: ExactStellarProof;
    requirement: ExactStellarAccept;
  }): Promise<X402VerifyResponse> {
    return this.runWithFailover(
      "/verify",
      {
        x402Version: 2,
        paymentPayload: input.proof,
        paymentRequirements: input.requirement,
      },
      parseVerifyResponse,
    );
  }

  /** Settle with failover. Business `success: false` fails closed without trying another provider. */
  async settle(input: {
    proof: ExactStellarProof;
    requirement: ExactStellarAccept;
  }): Promise<X402SettleResponse> {
    return this.runWithFailover(
      "/settle",
      {
        x402Version: 2,
        paymentPayload: input.proof,
        paymentRequirements: input.requirement,
      },
      parseSettleResponse,
    );
  }

  /**
   * Verify and settle with one provider, then fail over to the next provider
   * (starting again at verify) only on provider errors. A business rejection
   * stops immediately. If a settle call errors, no second provider is asked to
   * treat a later invalid verify result as a fresh payment; the caller gets a
   * 503-style error so it can ask the buyer to check Stellar first.
   */
  async verifyAndSettle(input: {
    proof: ExactStellarProof;
    requirement: ExactStellarAccept;
  }): Promise<X402ExactFlowResult> {
    const body = {
      x402Version: 2,
      paymentPayload: input.proof,
      paymentRequirements: input.requirement,
    };
    const failures: string[] = [];
    let settleAttempted = false;
    let attempted = false;
    for (const endpoint of this.endpoints) {
      if (!this.canAttempt(endpoint)) continue;
      attempted = true;
      try {
        await this.ensureHealthy(endpoint);
        const verifyRecord = await postFacilitator(
          endpoint.url,
          "/verify",
          body,
          this.fetchImpl,
          this.timeoutMs,
          endpoint.authHeader,
        );
        const verified = parseVerifyResponse(verifyRecord);
        if (!verified.isValid) {
          if (settleAttempted) {
            throw new X402FacilitatorError(
              "x402 payment verification failed after a settlement error; check the Stellar transaction before paying again.",
              "settle",
            );
          }
          this.recordSuccess(endpoint);
          return { verified, settled: null, facilitator: endpoint.url };
        }
        settleAttempted = true;
        const settleRecord = await postFacilitator(
          endpoint.url,
          "/settle",
          body,
          this.fetchImpl,
          this.timeoutMs,
          endpoint.authHeader,
        );
        const settled = parseSettleResponse(settleRecord);
        this.recordSuccess(endpoint);
        return { verified, settled, facilitator: endpoint.url };
      } catch (error) {
        this.recordFailure(endpoint, error);
        failures.push(`${endpoint.role} ${endpoint.url}: ${errorMessage(error)}`);
      }
    }
    const stage = settleAttempted ? "settle" : attempted ? "verify" : "supported";
    if (failures.length === 0) {
      throw new X402FacilitatorError("all x402 facilitators are in cooldown.", stage);
    }
    const prefix = settleAttempted
      ? "x402 settlement unavailable after verify; check the Stellar transaction before paying again"
      : "all x402 facilitators failed";
    throw new X402FacilitatorError(`${prefix}: ${failures.join("; ")}`, stage);
  }
}

export function createX402FacilitatorPool(options: X402FacilitatorOptions = {}): X402FacilitatorPool {
  return new X402FacilitatorPool(options);
}

export type X402FacilitatorInput = X402FacilitatorOptions | X402FacilitatorPool;

function poolFor(facilitator: X402FacilitatorInput | undefined): X402FacilitatorPool {
  return facilitator instanceof X402FacilitatorPool
    ? facilitator
    : createX402FacilitatorPool(facilitator ?? {});
}

/** Verify one standard x402 Stellar exact payment payload with a facilitator pool. */
export async function verifyExactStellarPayment(p: {
  proof: ExactStellarProof;
  requirement: ExactStellarAccept;
  facilitator?: X402FacilitatorInput;
}): Promise<X402VerifyResponse> {
  return poolFor(p.facilitator).verify({ proof: p.proof, requirement: p.requirement });
}

/** Settle one standard x402 Stellar exact payment payload with a facilitator pool. */
export async function settleExactStellarPayment(p: {
  proof: ExactStellarProof;
  requirement: ExactStellarAccept;
  facilitator?: X402FacilitatorInput;
}): Promise<X402SettleResponse> {
  return poolFor(p.facilitator).settle({ proof: p.proof, requirement: p.requirement });
}

/**
 * Check that the payment option the client accepted is exactly the option this
 * seller offered. Returns an error string when it does not match.
 */
export function exactStellarAcceptMismatch(
  accepted: ExactStellarAccept,
  expected: ExactStellarAccept,
): string | null {
  if (accepted.scheme !== EXACT_SCHEME) return "Payment scheme is not exact.";
  if (accepted.network !== STELLAR_TESTNET_NETWORK) return "Payment network is not stellar:testnet.";
  if (accepted.asset !== expected.asset) return "Payment asset does not match this seller.";
  if (accepted.payTo !== expected.payTo) return "Payment recipient does not match this seller.";
  if (accepted.amount !== expected.amount) return "Payment amount does not match the price.";
  if (accepted.extra?.areFeesSponsored !== expected.extra.areFeesSponsored) {
    return "Payment fee sponsorship option does not match this seller.";
  }
  return null;
}

/** Standard x402 Stellar requirement offered by the seller. */
export function createExactStellarRequirement(p: {
  amount7: string;
  stellarAsset: string;
  seller: string;
  maxTimeoutSeconds?: number;
}): ExactStellarAccept {
  return {
    scheme: EXACT_SCHEME,
    network: STELLAR_TESTNET_NETWORK,
    amount: p.amount7,
    asset: p.stellarAsset,
    payTo: p.seller,
    maxTimeoutSeconds: p.maxTimeoutSeconds ?? 300,
    extra: { areFeesSponsored: true },
  };
}
