import type { Invoice } from "@passport402/sdk";
import { links } from "./links";

export interface ReceiptLinks {
  base: string | null;
  lzScan: string | null;
  stellar: string | null;
}

export interface Receipt {
  invoiceId: string;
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
  return {
    invoiceId: invoice.id,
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
  };
}
