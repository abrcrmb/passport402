/** Pure helpers for payload and retry-note retention. */
export const DEFAULT_PAYLOAD_RETENTION_DAYS = 7;
export const RETRY_NOTE_PREFIX = "retry_note:";

export interface RetentionInvoiceRow {
  id: string;
  status?: string | null;
  served_at?: string | number | null;
  served_payload?: string | null;
}

export interface RetentionKvRow {
  key: string;
  value: string;
}

export interface RetentionPlan {
  cutoff: number;
  invoiceIds: string[];
  retryNoteKeys: string[];
}

export function retentionCutoffSeconds(nowSeconds: number, days: number): number {
  if (!Number.isFinite(nowSeconds)) throw new Error("Current time must be finite.");
  if (!Number.isFinite(days) || days <= 0) throw new Error("Retention days must be greater than zero.");
  return Math.floor(nowSeconds - days * 86_400);
}

export function planPayloadRetention(
  invoices: RetentionInvoiceRow[],
  kvRows: RetentionKvRow[],
  cutoff: number,
): RetentionPlan {
  const invoiceIds: string[] = [];
  for (const invoice of invoices) {
    const servedAt = invoice.served_at === null || invoice.served_at === undefined ? NaN : Number(invoice.served_at);
    if (
      invoice.status === "served" &&
      typeof invoice.served_payload === "string" &&
      invoice.served_payload.length > 0 &&
      Number.isFinite(servedAt) &&
      servedAt < cutoff
    ) {
      invoiceIds.push(invoice.id);
    }
  }
  const retryNoteKeys: string[] = [];
  for (const row of kvRows) {
    if (!row.key.startsWith(RETRY_NOTE_PREFIX)) continue;
    let at = NaN;
    try {
      const parsed = JSON.parse(row.value) as { at?: unknown };
      at = Number(parsed.at);
    } catch {
      continue;
    }
    if (Number.isFinite(at) && at < cutoff) retryNoteKeys.push(row.key);
  }
  return { cutoff, invoiceIds, retryNoteKeys };
}
