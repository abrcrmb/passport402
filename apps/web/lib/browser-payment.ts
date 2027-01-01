/**
 * Browser-safe helpers for the Passport 402 challenge and proof headers.
 * No Node-only APIs: works in a browser component and in unit tests.
 */

export const BROWSER_PAYMENT_NETWORK = "eip155:421614";
export const BROWSER_PAYMENT_PRICE_CAP6 = 250_000n;

export interface BrowserPassportChallenge {
  invoiceId: string;
  amount6: bigint;
  asset: string;
  payTo: string;
  seller: string;
  resourceUrl: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function base64ToBytes(base64: string): Uint8Array {
  const normalized = base64.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i] ?? 0);
  return btoa(binary);
}

export function decodeBrowserHeaderJson(header: string): unknown {
  const text = header.trim();
  if (!text) throw new Error("PAYMENT-REQUIRED header is empty.");
  let json: string;
  try {
    json = new TextDecoder().decode(base64ToBytes(text));
  } catch {
    throw new Error("PAYMENT-REQUIRED header is not valid base64.");
  }
  try {
    return JSON.parse(json) as unknown;
  } catch {
    throw new Error("PAYMENT-REQUIRED header is not valid JSON.");
  }
}

export function encodeBrowserHeaderJson(value: unknown): string {
  return bytesToBase64(new TextEncoder().encode(JSON.stringify(value)));
}

export function parseBrowserChallenge(header: string): BrowserPassportChallenge {
  const parsed = asRecord(decodeBrowserHeaderJson(header));
  const accepts = Array.isArray(parsed.accepts) ? parsed.accepts : [];
  const accept = accepts.map(asRecord).find((item) => item.scheme === "passport");
  if (!accept) throw new Error("Challenge has no Passport payment option.");
  if (accept.network !== BROWSER_PAYMENT_NETWORK) {
    throw new Error(`Passport challenge network is ${String(accept.network)}, expected Arbitrum Sepolia.`);
  }
  const amountText = String(accept.amount ?? "");
  if (!/^\d+$/.test(amountText)) throw new Error("Passport challenge amount is not a decimal integer.");
  const amount6 = BigInt(amountText);
  if (amount6 <= 0n) throw new Error("Passport challenge amount must be greater than zero.");
  const asset = String(accept.asset ?? "");
  const payTo = String(accept.payTo ?? "");
  if (!/^0x[0-9a-fA-F]{40}$/.test(asset) || !/^0x[0-9a-fA-F]{40}$/.test(payTo)) {
    throw new Error("Passport challenge has an invalid asset or router address.");
  }
  const extra = asRecord(accept.extra);
  const invoiceId = String(extra.invoiceId ?? "").toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(invoiceId)) throw new Error("Passport challenge invoice ID is invalid.");
  const seller = String(extra.stellarSeller ?? "");
  if (!seller) throw new Error("Passport challenge is missing the Stellar seller.");
  const resource = asRecord(parsed.resource);
  return {
    invoiceId,
    amount6,
    asset,
    payTo,
    seller,
    resourceUrl: typeof resource.url === "string" ? resource.url : "",
  };
}

export function encodeBrowserProof(input: { invoiceId: string; txHash: string }): string {
  const invoiceId = input.invoiceId.toLowerCase();
  const txHash = input.txHash.toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(invoiceId)) throw new Error("Invoice ID is invalid.");
  if (!/^0x[0-9a-f]{64}$/.test(txHash)) throw new Error("Transaction hash is invalid.");
  return encodeBrowserHeaderJson({
    x402Version: 2,
    scheme: "passport",
    network: BROWSER_PAYMENT_NETWORK,
    payload: { invoiceId, txHash },
  });
}

export function formatUsdc6(amount6: bigint): string {
  const whole = amount6 / 1_000_000n;
  const fraction = (amount6 % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}
