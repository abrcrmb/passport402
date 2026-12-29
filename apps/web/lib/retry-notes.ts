/**
 * Server-only: last retry note for an invoice, stored in the shared kv table.
 * Best effort: a note must never break a retry.
 */
import { getInvoiceDb } from "./db";

export const RETRY_NOTE_PREFIX = "retry_note:";

export type RetrySource = "background" | "demo" | "receipt" | "operator" | "server";

export interface RetryNote {
  at: number;
  source: RetrySource;
  reason: string;
  message: string;
  delivered: boolean;
  served: boolean;
}

const SOURCES: readonly RetrySource[] = ["background", "demo", "receipt", "operator", "server"];

export function retryNoteKey(invoiceId: string): string {
  return `${RETRY_NOTE_PREFIX}${invoiceId.toLowerCase()}`;
}

export async function recordRetryNote(invoiceId: string, note: RetryNote): Promise<void> {
  const db = getInvoiceDb();
  if (typeof db.kvSet !== "function") return;
  const safe: RetryNote = {
    at: Number.isFinite(note.at) ? note.at : Math.floor(Date.now() / 1000),
    source: SOURCES.includes(note.source) ? note.source : "server",
    reason: String(note.reason).slice(0, 80),
    message: String(note.message).slice(0, 300),
    delivered: note.delivered === true,
    served: note.served === true,
  };
  try {
    await db.kvSet(retryNoteKey(invoiceId), JSON.stringify(safe));
  } catch {
    // Retry notes are diagnostic only.
  }
}

export async function readRetryNote(invoiceId: string): Promise<RetryNote | null> {
  const db = getInvoiceDb();
  if (typeof db.kvGet !== "function") return null;
  let raw: string | undefined;
  try {
    raw = await db.kvGet(retryNoteKey(invoiceId));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<RetryNote>;
    if (typeof value.at !== "number" || !Number.isFinite(value.at)) return null;
    if (typeof value.reason !== "string" || typeof value.message !== "string") return null;
    const source = SOURCES.includes(value.source as RetrySource) ? (value.source as RetrySource) : "server";
    return {
      at: value.at,
      source,
      reason: value.reason.slice(0, 80),
      message: value.message.slice(0, 300),
      delivered: value.delivered === true,
      served: value.served === true,
    };
  } catch {
    return null;
  }
}
