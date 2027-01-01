import type { Invoice } from "@passport402/sdk";
import { RECEIPT_SCHEMA_VERSION, signReceipt, type ReceiptSignature } from "@passport402/sdk/receipt";
import { createStellarReaderFromDeployment } from "@passport402/sdk/stellar";
import { deployment } from "./deployment";
import { getInvoiceDb } from "./db";
import { links } from "./links";

const LZ_SCAN_API = "https://scan-testnet.layerzero-api.com/v1/messages/tx";
const GUID_PATTERN = /^0x[0-9a-fA-F]{64}$/;
const LZ_LOOKUP_TIMEOUT_MS = 5_000;

interface LzScanMessage {
  guid?: string;
  pathway?: {
    srcEid?: number;
    dstEid?: number;
    sender?: { address?: string };
  };
  source?: { tx?: { txHash?: string } };
}

interface LzScanResponse {
  data?: LzScanMessage[];
}

export interface ReceiptLinks {
  base: string | null;
  lzScan: string | null;
  stellar: string | null;
}

export type PaymentPath = "passport" | "exact" | "unknown";

/** Classify a stored invoice as a cross-chain `passport` payment or a standard x402 `exact` payment. */
export function paymentPath(
  invoice: Pick<Invoice, "baseTx" | "lzGuid" | "stellarTx">,
): PaymentPath {
  if (invoice.baseTx || invoice.lzGuid) return "passport";
  if (invoice.stellarTx) return "exact";
  return "unknown";
}

export interface Receipt {
  schemaVersion: string;
  invoiceId: string;
  path: PaymentPath;
  status: Invoice["status"];
  amount6: string;
  amount7: string;
  seller: string;
  resource: string;
  baseTx: string | null;
  lzGuid: string | null;
  stellarTx: string | null;
  createdAt: number;
  paidAt: number | null;
  servedAt: number | null;
  links: ReceiptLinks;
  payload: unknown;
  signature: ReceiptSignature | null;
}

/** Read the Stellar settlement tx from the contract event when an older row lacks it. */
export async function backfillStellarTx(invoice: Invoice): Promise<Invoice> {
  if (invoice.stellarTx || (invoice.status !== "paid" && invoice.status !== "served")) return invoice;
  try {
    const reader = createStellarReaderFromDeployment(deployment, deployment.stellar.seller);
    const tx = await reader.settlementTx(invoice.id);
    if (!tx) return invoice;
    await getInvoiceDb().updateInvoice(invoice.id, { stellarTx: tx });
    return { ...invoice, stellarTx: tx };
  } catch {
    return invoice;
  }
}

/** Pick the LayerZero GUID for this payment's Arbitrum transaction from a Scan API response. */
export function pickLzGuid(payload: LzScanResponse, baseTx: string): string | null {
  const tx = baseTx.toLowerCase();
  const messages = Array.isArray(payload.data) ? payload.data : [];
  for (const message of messages) {
    const guid = message.guid;
    if (typeof guid !== "string" || !GUID_PATTERN.test(guid)) continue;
    const sourceTx = message.source?.tx?.txHash;
    if (sourceTx && sourceTx.toLowerCase() !== tx) continue;
    const srcEid = message.pathway?.srcEid;
    if (typeof srcEid === "number" && srcEid !== deployment.arbitrumSepolia.eid) continue;
    const dstEid = message.pathway?.dstEid;
    if (typeof dstEid === "number" && dstEid !== deployment.stellar.eid) continue;
    const sender = message.pathway?.sender?.address;
    if (sender && sender.toLowerCase() !== deployment.arbitrumSepolia.router.toLowerCase()) continue;
    return guid.toLowerCase();
  }
  return null;
}

/** Look up the LayerZero GUID from LayerZero Scan when an older row lacks it. Best effort; never throws. */
export async function backfillLzGuid(invoice: Invoice): Promise<Invoice> {
  if (invoice.lzGuid || !invoice.baseTx) return invoice;
  try {
    const response = await fetch(`${LZ_SCAN_API}/${invoice.baseTx}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(LZ_LOOKUP_TIMEOUT_MS),
    });
    if (!response.ok) return invoice;
    const payload = (await response.json()) as LzScanResponse;
    const guid = pickLzGuid(payload, invoice.baseTx);
    if (!guid) return invoice;
    await getInvoiceDb().updateInvoice(invoice.id, { lzGuid: guid });
    return { ...invoice, lzGuid: guid };
  } catch {
    return invoice;
  }
}

/** Fill the missing settlement tx and LayerZero GUID before building a receipt. */
export async function prepareReceipt(invoice: Invoice): Promise<Invoice> {
  const withStellar = await backfillStellarTx(invoice);
  return backfillLzGuid(withStellar);
}

export function buildReceipt(invoice: Invoice): Receipt {
  let payload: unknown = null;
  if (invoice.servedPayload) {
    try {
      payload = JSON.parse(invoice.servedPayload) as unknown;
    } catch {
      payload = invoice.servedPayload;
    }
  }
  const lzHash = invoice.baseTx ?? invoice.lzGuid;
  const receipt: Receipt = {
    schemaVersion: RECEIPT_SCHEMA_VERSION,
    invoiceId: invoice.id,
    path: paymentPath(invoice),
    status: invoice.status,
    amount6: invoice.price6,
    amount7: invoice.price7,
    seller: invoice.seller,
    resource: invoice.resource,
    baseTx: invoice.baseTx,
    lzGuid: invoice.lzGuid,
    stellarTx: invoice.stellarTx,
    createdAt: invoice.createdAt,
    paidAt: invoice.paidAt,
    servedAt: invoice.servedAt,
    links: {
      base: invoice.baseTx ? links.arbTx(invoice.baseTx) : null,
      lzScan: lzHash ? links.lzScan(lzHash) : null,
      stellar: invoice.stellarTx ? links.stellarTx(invoice.stellarTx) : null,
    },
    payload,
    signature: null,
  };
  const signingKey = process.env.RECEIPT_SIGNING_KEY?.trim();
  if (!signingKey) return receipt;
  return signReceipt(receipt, signingKey);
}
