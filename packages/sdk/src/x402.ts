/**
 * Standard x402 Stellar `exact` scheme helpers.
 *
 * The seller offers the standard `exact` option next to the custom `passport`
 * option. A standard x402 client (for example `@x402/fetch` + `@x402/stellar`)
 * signs a Soroban USDC transfer authorization. The seller verifies and settles
 * it through an x402 facilitator (`/verify`, `/settle`) and serves only after
 * settlement succeeds. Fail closed on every error.
 */
import {
  EXACT_SCHEME,
  STELLAR_TESTNET_NETWORK,
  type ExactStellarAccept,
  type ExactStellarProof,
} from "./challenge.ts";

export const DEFAULT_X402_FACILITATOR_URL = "https://x402.org/facilitator";

export interface X402FacilitatorOptions {
  /** Facilitator base URL. Default: X402_FACILITATOR_URL or https://x402.org/facilitator. */
  url?: string;
  /** Injected fetch for tests. Default: globalThis.fetch. */
  fetchImpl?: typeof fetch;
  /** Request timeout in milliseconds. Default: 30000. */
  timeoutMs?: number;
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

export class X402FacilitatorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "X402FacilitatorError";
  }
}

function facilitatorUrl(options: X402FacilitatorOptions = {}): string {
  return (options.url ?? process.env.X402_FACILITATOR_URL ?? DEFAULT_X402_FACILITATOR_URL).replace(/\/+$/, "");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

async function postFacilitator<T extends Record<string, unknown>>(
  path: "/verify" | "/settle",
  body: unknown,
  options: X402FacilitatorOptions,
): Promise<T> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (!fetchImpl) throw new X402FacilitatorError("No fetch implementation available for the x402 facilitator.");
  const timeoutMs = options.timeoutMs ?? 30_000;
  let response: Response;
  try {
    response = await fetchImpl(`${facilitatorUrl(options)}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new X402FacilitatorError(
      `x402 facilitator ${path} request failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    throw new X402FacilitatorError(`x402 facilitator ${path} returned invalid JSON (HTTP ${response.status}).`);
  }
  const record = asRecord(parsed);
  if (!record) {
    throw new X402FacilitatorError(`x402 facilitator ${path} returned a non-object response (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    // Well-formed failure bodies still let the caller fail closed with the reason.
    if ((path === "/verify" && typeof record.isValid === "boolean") ||
        (path === "/settle" && typeof record.success === "boolean")) {
      return record as T;
    }
    throw new X402FacilitatorError(
      `x402 facilitator ${path} failed (HTTP ${response.status}): ${optionalString(record.errorMessage) ?? optionalString(record.error) ?? "unknown error"}`,
    );
  }
  return record as T;
}

/** Verify one standard x402 Stellar exact payment payload with a facilitator. */
export async function verifyExactStellarPayment(p: {
  proof: ExactStellarProof;
  requirement: ExactStellarAccept;
  facilitator?: X402FacilitatorOptions;
}): Promise<X402VerifyResponse> {
  const record = await postFacilitator<Record<string, unknown>>(
    "/verify",
    {
      x402Version: 2,
      paymentPayload: p.proof,
      paymentRequirements: p.requirement,
    },
    p.facilitator ?? {},
  );
  if (typeof record.isValid !== "boolean") {
    throw new X402FacilitatorError("x402 facilitator /verify response is missing isValid.");
  }
  return {
    isValid: record.isValid,
    ...(optionalString(record.invalidReason) ? { invalidReason: optionalString(record.invalidReason) } : {}),
    ...(optionalString(record.invalidMessage) ? { invalidMessage: optionalString(record.invalidMessage) } : {}),
    ...(optionalString(record.payer) ? { payer: optionalString(record.payer) } : {}),
  };
}

/** Settle one standard x402 Stellar exact payment payload with a facilitator. */
export async function settleExactStellarPayment(p: {
  proof: ExactStellarProof;
  requirement: ExactStellarAccept;
  facilitator?: X402FacilitatorOptions;
}): Promise<X402SettleResponse> {
  const record = await postFacilitator<Record<string, unknown>>(
    "/settle",
    {
      x402Version: 2,
      paymentPayload: p.proof,
      paymentRequirements: p.requirement,
    },
    p.facilitator ?? {},
  );
  if (typeof record.success !== "boolean") {
    throw new X402FacilitatorError("x402 facilitator /settle response is missing success.");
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
