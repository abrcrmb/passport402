/**
 * x402 v2 header helpers.
 * PAYMENT-REQUIRED: server -> client. PAYMENT-SIGNATURE: client -> server.
 * PAYMENT-RESPONSE: server -> client (settlement result for standard `exact`).
 * All are base64 JSON.
 *
 * Two payment options can appear in `accepts`:
 * - `passport`: custom cross-chain scheme (Arbitrum Sepolia USDC -> LayerZero -> Stellar).
 * - `exact`: standard x402 Stellar scheme (Soroban USDC transfer to the seller on Stellar).
 */
import { z } from "zod";
import type { Hex } from "./types.ts";

export const PAYMENT_REQUIRED_HEADER = "PAYMENT-REQUIRED";
export const PAYMENT_SIGNATURE_HEADER = "PAYMENT-SIGNATURE";
export const PAYMENT_RESPONSE_HEADER = "PAYMENT-RESPONSE";
export const PASSPORT_SCHEME = "passport";
export const EXACT_SCHEME = "exact";
export const ARBITRUM_SEPOLIA_NETWORK = "eip155:421614";
export const STELLAR_TESTNET_NETWORK = "stellar:testnet";

const hexAddress = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "must be a 20-byte hex address");
const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "must be 32 bytes of hex");
const uintString = z.string().regex(/^\d+$/, "must be a decimal integer string");

export const passportAcceptSchema = z.object({
  scheme: z.literal(PASSPORT_SCHEME),
  network: z.literal(ARBITRUM_SEPOLIA_NETWORK),
  amount: uintString,
  asset: hexAddress,
  payTo: hexAddress,
  maxTimeoutSeconds: z.number().int().positive(),
  extra: z.object({
    invoiceId: hex32,
    stellarSeller: z.string().min(1).max(64),
    stellarSettlement: z.string().min(1),
    stellarAsset: z.string().min(1),
    stellarAmount: uintString,
    name: z.string().optional(),
    version: z.string().optional(),
  }),
});

export const exactStellarAcceptSchema = z
  .object({
    scheme: z.literal(EXACT_SCHEME),
    network: z.literal(STELLAR_TESTNET_NETWORK),
    amount: uintString,
    asset: z.string().min(1),
    payTo: z.string().min(1),
    maxTimeoutSeconds: z.number().positive(),
    extra: z
      .object({
        areFeesSponsored: z.boolean(),
      })
      .passthrough(),
  })
  .passthrough();

export const paymentRequiredAcceptSchema = z.union([
  passportAcceptSchema,
  exactStellarAcceptSchema,
]);

export const paymentRequiredSchema = z.object({
  x402Version: z.literal(2),
  error: z.string().optional(),
  resource: z.object({
    url: z.string().min(1),
    description: z.string().optional(),
    mimeType: z.string().optional(),
  }),
  accepts: z.array(paymentRequiredAcceptSchema).min(1),
});

export const paymentProofSchema = z.object({
  x402Version: z.literal(2),
  scheme: z.literal(PASSPORT_SCHEME),
  network: z.literal(ARBITRUM_SEPOLIA_NETWORK),
  payload: z.object({
    invoiceId: hex32,
    txHash: z
      .string()
      .regex(/^0x[0-9a-fA-F]{64}$/, "must be a 32-byte transaction hash")
      .optional(),
  }),
});

/** Standard x402 v2 PaymentPayload for the Stellar `exact` scheme. */
export const exactStellarProofSchema = z.object({
  x402Version: z.literal(2),
  resource: z
    .object({
      url: z.string().min(1),
    })
    .passthrough()
    .optional(),
  accepted: exactStellarAcceptSchema,
  payload: z
    .object({
      transaction: z.string().min(1),
    })
    .passthrough(),
  extensions: z.record(z.string(), z.unknown()).optional().nullable(),
});

export type PassportAccept = z.infer<typeof passportAcceptSchema>;
export type ExactStellarAccept = z.infer<typeof exactStellarAcceptSchema>;
export type PaymentRequiredAccept = z.infer<typeof paymentRequiredAcceptSchema>;
export type PaymentRequired = z.infer<typeof paymentRequiredSchema>;
export type PaymentProof = z.infer<typeof paymentProofSchema>;
export type ExactStellarProof = z.infer<typeof exactStellarProofSchema>;
export type AnyPaymentProof = PaymentProof | ExactStellarProof;

export function isPassportAccept(accept: PaymentRequiredAccept): accept is PassportAccept {
  return accept.scheme === PASSPORT_SCHEME;
}

export function isExactStellarAccept(accept: PaymentRequiredAccept): accept is ExactStellarAccept {
  return accept.scheme === EXACT_SCHEME;
}

export function encodeHeaderJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
}

export function decodeHeaderJson(header: string): unknown {
  const text = header.trim();
  if (!text) throw new Error("Header is empty.");
  let json: string;
  try {
    json = Buffer.from(text, "base64").toString("utf8");
  } catch {
    throw new Error("Header is not valid base64.");
  }
  try {
    return JSON.parse(json) as unknown;
  } catch {
    throw new Error("Header is not valid JSON.");
  }
}

export function encodePaymentRequired(value: PaymentRequired): string {
  const parsed = paymentRequiredSchema.parse(value);
  return encodeHeaderJson(parsed);
}

export function decodePaymentRequired(header: string): PaymentRequired {
  const parsed = paymentRequiredSchema.safeParse(decodeHeaderJson(header));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Invalid PAYMENT-REQUIRED header: ${issue ? `${issue.path.join(".")} ${issue.message}` : "shape error"}.`,
    );
  }
  return parsed.data;
}

export function encodeProof(value: AnyPaymentProof): string {
  const parsed =
    "scheme" in value && value.scheme === PASSPORT_SCHEME
      ? paymentProofSchema.parse(value)
      : exactStellarProofSchema.parse(value);
  return encodeHeaderJson(parsed);
}

export function decodeProof(header: string): PaymentProof {
  const parsed = paymentProofSchema.safeParse(decodeHeaderJson(header));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Invalid PAYMENT-SIGNATURE header: ${issue ? `${issue.path.join(".")} ${issue.message}` : "shape error"}.`,
    );
  }
  return parsed.data;
}

export function decodeExactStellarProof(header: string): ExactStellarProof {
  const parsed = exactStellarProofSchema.safeParse(decodeHeaderJson(header));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Invalid PAYMENT-SIGNATURE header: ${issue ? `${issue.path.join(".")} ${issue.message}` : "shape error"}.`,
    );
  }
  return parsed.data;
}

/** Decode either a Passport proof or a standard x402 Stellar `exact` payload. */
export function decodeAnyProof(header: string): AnyPaymentProof {
  const raw = decodeHeaderJson(header);
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    if (record.scheme === PASSPORT_SCHEME) return decodeProof(header);
    const accepted = record.accepted;
    if (
      accepted &&
      typeof accepted === "object" &&
      (accepted as Record<string, unknown>).scheme === EXACT_SCHEME
    ) {
      return decodeExactStellarProof(header);
    }
  }
  throw new Error("Invalid PAYMENT-SIGNATURE header: unknown payment scheme.");
}

export interface CreatePaymentRequiredOptions {
  invoiceId: Hex;
  amount6: string;
  amount7: string;
  asset: string;
  payTo: string;
  stellarSeller: string;
  stellarSettlement: string;
  stellarAsset: string;
  resourceUrl: string;
  description?: string;
  mimeType?: string;
  maxTimeoutSeconds?: number;
  error?: string;
  /** Include the standard x402 Stellar `exact` option. Default: false. */
  x402Stellar?: boolean;
}

export function createPaymentRequired(options: CreatePaymentRequiredOptions): PaymentRequired {
  const maxTimeoutSeconds = options.maxTimeoutSeconds ?? 300;
  const accepts: PaymentRequiredAccept[] = [
    {
      scheme: PASSPORT_SCHEME,
      network: ARBITRUM_SEPOLIA_NETWORK,
      amount: options.amount6,
      asset: options.asset,
      payTo: options.payTo,
      maxTimeoutSeconds,
      extra: {
        invoiceId: options.invoiceId,
        stellarSeller: options.stellarSeller,
        stellarSettlement: options.stellarSettlement,
        stellarAsset: options.stellarAsset,
        stellarAmount: options.amount7,
        name: "USDC",
        version: "2",
      },
    },
  ];
  if (options.x402Stellar) {
    accepts.push({
      scheme: EXACT_SCHEME,
      network: STELLAR_TESTNET_NETWORK,
      amount: options.amount7,
      asset: options.stellarAsset,
      payTo: options.stellarSeller,
      maxTimeoutSeconds,
      extra: { areFeesSponsored: true },
    });
  }
  return paymentRequiredSchema.parse({
    x402Version: 2,
    error: options.error ?? "PAYMENT-SIGNATURE header is required",
    resource: {
      url: options.resourceUrl,
      ...(options.description ? { description: options.description } : {}),
      ...(options.mimeType ? { mimeType: options.mimeType } : {}),
    },
    accepts,
  });
}

export function createProof(input: { invoiceId: string; txHash?: string }): PaymentProof {
  return paymentProofSchema.parse({
    x402Version: 2,
    scheme: PASSPORT_SCHEME,
    network: ARBITRUM_SEPOLIA_NETWORK,
    payload: {
      invoiceId: input.invoiceId,
      ...(input.txHash ? { txHash: input.txHash } : {}),
    },
  });
}

/** Parse a decimal USDC price ("0.25") into raw 6-decimal units without floats. */
export function parseUsdc6(price: string): bigint {
  const text = price.trim();
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text);
  if (!match) throw new Error(`Invalid USDC price: ${price}. Use a decimal string with up to 6 decimals.`);
  const whole = BigInt(match[1] ?? "0");
  const frac = BigInt((match[2] ?? "").padEnd(6, "0"));
  return whole * 1_000_000n + frac;
}

