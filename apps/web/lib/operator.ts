/** Server-only data for the protected operator view. */
import { getInvoiceDb } from "./db";
import { isoTime } from "./format";
import { links } from "./links";
import { readRetryNote, type RetryNote } from "./retry-notes";

export interface OperatorPendingInvoice {
  invoiceId: string;
  resource: string;
  price6: string;
  createdAt: number;
  createdAtIso: string;
  proofAt: number | null;
  proofAtIso: string;
  baseTx: string | null;
  lzGuid: string | null;
  links: { base: string | null; lzScan: string | null; receiptPage: string };
  lastRetry: RetryNote | null;
}

/** List proof_received invoices, oldest first, with the last retry note. */
export function listProofReceivedInvoices(limit = 100): OperatorPendingInvoice[] {
  const db = getInvoiceDb();
  const rows = typeof db.listInvoices === "function" ? db.listInvoices(Math.max(limit, 500)) : [];
  return rows
    .filter((invoice) => invoice.status === "proof_received")
    .sort((a, b) => (a.proofAt ?? a.createdAt) - (b.proofAt ?? b.createdAt))
    .slice(0, limit)
    .map((invoice) => {
      const lzHash = invoice.baseTx ?? invoice.lzGuid;
      return {
        invoiceId: invoice.id,
        resource: invoice.resource,
        price6: invoice.price6,
        createdAt: invoice.createdAt,
        createdAtIso: isoTime(invoice.createdAt),
        proofAt: invoice.proofAt,
        proofAtIso: isoTime(invoice.proofAt ?? invoice.createdAt),
        baseTx: invoice.baseTx,
        lzGuid: invoice.lzGuid,
        links: {
          base: invoice.baseTx ? links.arbTx(invoice.baseTx) : null,
          lzScan: lzHash ? links.lzScan(lzHash) : null,
          receiptPage: links.receiptPage(invoice.id),
        },
        lastRetry: readRetryNote(invoice.id),
      };
    });
}
