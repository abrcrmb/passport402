import { createHmac, randomUUID } from "node:crypto";
import type { Invoice } from "./types.ts";

export type SellerWebhookEventName =
  | "invoice.paid"
  | "invoice.served"
  | "invoice.failed"
  | "invoice.retried";

export interface SellerWebhookInvoice {
  invoiceId: string;
  resource: string;
  seller: string;
  price6: string;
  price7: string;
  status: Invoice["status"];
  createdAt: number | null;
  proofAt: number | null;
  paidAt: number | null;
  servedAt: number | null;
  baseTx: string | null;
  lzGuid: string | null;
  stellarTx: string | null;
}

export interface SellerWebhookEvent {
  id: string;
  event: SellerWebhookEventName;
  createdAt: string;
  createdAtSeconds: number;
  invoice: SellerWebhookInvoice;
  retry?: Record<string, unknown>;
}

export interface SellerWebhookConfig {
  url: string;
  secret: string;
}

/** Extract public invoice fields only. Served payloads are never sent to webhooks. */
export function invoiceWebhookSummary(
  invoice: Partial<Invoice> & Pick<Invoice, "id" | "resource" | "seller" | "price6" | "price7" | "status">,
): SellerWebhookInvoice {
  return {
    invoiceId: invoice.id,
    resource: invoice.resource,
    seller: invoice.seller,
    price6: invoice.price6,
    price7: invoice.price7,
    status: invoice.status,
    createdAt: Number.isFinite(invoice.createdAt) ? Number(invoice.createdAt) : null,
    proofAt: Number.isFinite(invoice.proofAt) ? Number(invoice.proofAt) : null,
    paidAt: Number.isFinite(invoice.paidAt) ? Number(invoice.paidAt) : null,
    servedAt: Number.isFinite(invoice.servedAt) ? Number(invoice.servedAt) : null,
    baseTx: typeof invoice.baseTx === "string" ? invoice.baseTx : null,
    lzGuid: typeof invoice.lzGuid === "string" ? invoice.lzGuid : null,
    stellarTx: typeof invoice.stellarTx === "string" ? invoice.stellarTx : null,
  };
}

export function buildSellerWebhookEvent(
  event: SellerWebhookEventName,
  invoice: Partial<Invoice> & Pick<Invoice, "id" | "resource" | "seller" | "price6" | "price7" | "status">,
  options: { nowMs?: number; retry?: Record<string, unknown>; id?: string } = {},
): SellerWebhookEvent {
  const nowMs = options.nowMs ?? Date.now();
  const createdAtSeconds = Math.floor(nowMs / 1000);
  return {
    id: options.id ?? randomUUID(),
    event,
    createdAt: new Date(nowMs).toISOString(),
    createdAtSeconds,
    invoice: invoiceWebhookSummary(invoice),
    ...(options.retry ? { retry: options.retry } : {}),
  };
}

export function signSellerWebhookBody(body: string, secret: string): string {
  if (!secret) throw new Error("Seller webhook secret is empty.");
  return `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;
}

export function sellerWebhookConfig(env: NodeJS.ProcessEnv = process.env): SellerWebhookConfig | null {
  const url = String(env.SELLER_WEBHOOK_URL ?? "").trim();
  const secret = String(env.SELLER_WEBHOOK_SECRET ?? "").trim();
  if (!url || !secret) return null;
  return { url, secret };
}

export async function deliverSellerWebhook({
  url,
  secret,
  event,
  fetchImpl = globalThis.fetch,
  timeoutMs = 5_000,
}: {
  url: string;
  secret: string;
  event: SellerWebhookEvent;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ status: number; eventId: string }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Seller webhook URL is not valid.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Seller webhook URL must use http or https.");
  }
  if (!secret) throw new Error("Seller webhook secret is empty.");
  const body = JSON.stringify(event);
  const signature = signSellerWebhookBody(body, secret);
  let response: Response;
  try {
    response = await fetchImpl(parsed.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-passport-event": event.event,
        "x-passport-event-id": event.id,
        "x-passport-signature": signature,
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error))
      .split(url)
      .join("[redacted]")
      .split(secret)
      .join("[redacted]")
      .slice(0, 240);
    throw new Error(`Seller webhook delivery failed: ${message}`);
  }
  if (!response.ok) {
    try {
      await response.body?.cancel?.();
    } catch {
      // Ignore body cancel errors.
    }
    throw new Error(`Seller webhook returned HTTP ${response.status}.`);
  }
  try {
    await response.body?.cancel?.();
  } catch {
    // Ignore body cancel errors.
  }
  return { status: response.status, eventId: event.id };
}

export async function sendSellerWebhookFromEnv({
  event,
  invoice,
  retry,
  fetchImpl,
  env = process.env,
  nowMs,
}: {
  event: SellerWebhookEventName;
  invoice: Partial<Invoice> & Pick<Invoice, "id" | "resource" | "seller" | "price6" | "price7" | "status">;
  retry?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  nowMs?: number;
}): Promise<{ sent: boolean; status?: number; eventId?: string }> {
  const config = sellerWebhookConfig(env);
  if (!config) return { sent: false };
  const payload = buildSellerWebhookEvent(event, invoice, { retry, nowMs });
  const result = await deliverSellerWebhook({
    url: config.url,
    secret: config.secret,
    event: payload,
    fetchImpl,
  });
  return { sent: true, status: result.status, eventId: result.eventId };
}

/** Best-effort sender for request paths. Never throws and never logs secrets. */
export function emitSellerWebhookFromEnv(input: {
  event: SellerWebhookEventName;
  invoice: Partial<Invoice> & Pick<Invoice, "id" | "resource" | "seller" | "price6" | "price7" | "status">;
  retry?: Record<string, unknown>;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  nowMs?: number;
}): void {
  void sendSellerWebhookFromEnv(input).catch(() => undefined);
}
