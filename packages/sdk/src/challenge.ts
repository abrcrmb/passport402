/**
 * x402 v2 header helpers for the custom `passport` scheme.
 * PAYMENT-REQUIRED: server -> client. PAYMENT-SIGNATURE: client -> server.
 * Both are base64 JSON.
 */
import { z } from "zod";
import type { Hex } from "./types.js";

export const PAYMENT_REQUIRED_HEADER = "PAYMENT-REQUIRED";
export const PAYMENT_SIGNATURE_HEADER = "PAYMENT-SIGNATURE";
export const PASSPORT_SCHEME = "passport";
export const ARBITRUM_SEPOLIA_NETWORK = "eip155:421614";

const hexAddress = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "must be a 20-byte hex address");
const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "must be 32 bytes of hex");
const uintString = z.string().regex(/^\d+$/, "must be a decimal integer string");

export const paymentRequiredAcceptSchema = z.object({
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

export type PaymentRequiredAccept = z.infer<typeof paymentRequiredAcceptSchema>;
export type PaymentRequired = z.infer<typeof paymentRequiredSchema>;
export type PaymentProof = z.infer<typeof paymentProofSchema>;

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

export function encodeProof(value: PaymentProof): string {
  const parsed = paymentProofSchema.parse(value);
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
}

export function createPaymentRequired(options: CreatePaymentRequiredOptions): PaymentRequired {
  return paymentRequiredSchema.parse({
    x402Version: 2,
    error: options.error ?? "PAYMENT-SIGNATURE header is required",
    resource: {
      url: options.resourceUrl,
      ...(options.description ? { description: options.description } : {}),
      ...(options.mimeType ? { mimeType: options.mimeType } : {}),
    },
    accepts: [
      {
        scheme: PASSPORT_SCHEME,
        network: ARBITRUM_SEPOLIA_NETWORK,
        amount: options.amount6,
        asset: options.asset,
        payTo: options.payTo,
        maxTimeoutSeconds: options.maxTimeoutSeconds ?? 300,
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
    ],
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
