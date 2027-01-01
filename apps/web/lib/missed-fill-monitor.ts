/**
 * Server-only missed-fill monitor.
 *
 * Finds invoices that were paid and proven on Arbitrum (`proof_received`) but
 * are still not settled on Stellar after the retry window. Posts a JSON alert
 * to MISSED_FILL_WEBHOOK_URL, at most once per invoice. The URL is read on the
 * server only and is never logged or returned by status().
 */
import type { Invoice } from "@passport402/sdk";
import { getInvoiceDb } from "./db";
import { maintenanceModeEnabled, publicUrl } from "./env";

export const MISSED_FILL_STATUS_KEY = "missed_fill_status";
export const MISSED_FILL_LOCK_NAME = "missed_fill_monitor";
const MISSED_FILL_ALERTED_PREFIX = "missed_fill_alerted:";
export const MISSED_FILL_DEFAULT_AGE_SECONDS = 15 * 60;
export const MISSED_FILL_DEFAULT_INTERVAL_MS = 5 * 60_000;
const MISSED_FILL_INITIAL_DELAY_MS = 30_000;
const MISSED_FILL_LOCK_TTL_SECONDS = 120;
const MISSED_FILL_MAX_PER_RUN = 20;
const INVOICE_SCAN_LIMIT = 200;
const MIN_INTERVAL_MS = 30_000;
const MAX_INTERVAL_MS = 3_600_000;

export type MissedFillSkipped = "disabled" | "maintenance" | "running" | "invalid_config" | "error";

export interface MissedFillItem {
  invoiceId: string;
  resource: string;
  seller: string;
  price6: string;
  createdAt: number;
  proofAt: number | null;
  baseTx: string | null;
  ageSeconds: number;
  receiptUrl: string | null;
}

export interface MissedFillRunSummary {
  ran: boolean;
  skipped?: MissedFillSkipped;
  scanned: number;
  missed: number;
  alerted: number;
  message: string | null;
}

export interface MissedFillRunStatus {
  at: number;
  atIso: string;
  ran: boolean;
  skipped: MissedFillSkipped | null;
  scanned: number;
  missed: number;
  alerted: number;
  message: string | null;
}

export interface MissedFillStatus {
  enabled: boolean;
  intervalMs: number;
  ageSeconds: number;
  lastRun: MissedFillRunStatus | null;
}

export interface MissedFillOptions {
  now?: number;
  ageSeconds?: number;
  fetchImpl?: typeof fetch;
}

interface MissedFillTimers {
  interval: ReturnType<typeof setInterval>;
  initial: ReturnType<typeof setTimeout>;
}

type MissedFillGlobals = typeof globalThis & {
  __passportMissedFillTimers?: MissedFillTimers;
};

function webhookUrl(): string {
  return (process.env.MISSED_FILL_WEBHOOK_URL ?? "").trim();
}

/** Optional Authorization header value for the webhook, e.g. "Bearer tk_...". Server-only. */
function webhookAuth(): string {
  return (process.env.MISSED_FILL_WEBHOOK_AUTH ?? "").trim();
}

function webhookRequestHeaders(): Record<string, string> {
  const auth = webhookAuth();
  return { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) };
}

export function missedFillMonitorEnabled(): boolean {
  return webhookUrl().length > 0 && !maintenanceModeEnabled();
}

function positiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function missedFillAgeSeconds(): number {
  return Math.floor(positiveNumber(process.env.MISSED_FILL_AGE_SECONDS, MISSED_FILL_DEFAULT_AGE_SECONDS));
}

export function missedFillIntervalMs(): number {
  const value = positiveNumber(process.env.MISSED_FILL_INTERVAL_MS, MISSED_FILL_DEFAULT_INTERVAL_MS);
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.floor(value)));
}

function validWebhookUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

function shortText(error: unknown): string {
  let text = error instanceof Error ? error.message : String(error);
  const secret = webhookUrl();
  if (secret) text = text.split(secret).join("[redacted]");
  const auth = webhookAuth();
  if (auth) text = text.split(auth).join("[redacted]");
  return text.replace(/\s+/g, " ").trim().slice(0, 240);
}

function skippedSummary(skipped: MissedFillSkipped): MissedFillRunSummary {
  return { ran: false, skipped, scanned: 0, missed: 0, alerted: 0, message: null };
}

function isMissedFill(invoice: Invoice, now: number, ageSeconds: number): boolean {
  if (invoice.status !== "proof_received") return false;
  const provenAt = invoice.proofAt ?? invoice.createdAt;
  return Number.isFinite(provenAt) && provenAt <= now - ageSeconds;
}

async function writeRunStatus(summary: MissedFillRunSummary, now: number): Promise<void> {
  try {
    const db = getInvoiceDb();
    if (typeof db.kvSet !== "function") return;
    const lastRun: MissedFillRunStatus = {
      at: now,
      atIso: new Date(now * 1000).toISOString(),
      ran: summary.ran,
      skipped: summary.skipped ?? null,
      scanned: summary.scanned,
      missed: summary.missed,
      alerted: summary.alerted,
      message: summary.message,
    };
    await db.kvSet(MISSED_FILL_STATUS_KEY, JSON.stringify(lastRun));
  } catch {
    // Status is diagnostic only; never break a run.
  }
}

export async function readMissedFillStatus(): Promise<MissedFillStatus> {
  let lastRun: MissedFillRunStatus | null = null;
  try {
    const db = getInvoiceDb();
    const raw = typeof db.kvGet === "function" ? await db.kvGet(MISSED_FILL_STATUS_KEY) : undefined;
    if (raw) {
      const value = JSON.parse(raw) as Partial<MissedFillRunStatus>;
      if (typeof value.at === "number" && Number.isFinite(value.at)) {
        lastRun = {
          at: value.at,
          atIso:
            typeof value.atIso === "string" ? value.atIso : new Date(value.at * 1000).toISOString(),
          ran: value.ran === true,
          skipped: typeof value.skipped === "string" ? (value.skipped as MissedFillSkipped) : null,
          scanned: Number(value.scanned) || 0,
          missed: Number(value.missed) || 0,
          alerted: Number(value.alerted) || 0,
          message: typeof value.message === "string" ? value.message : null,
        };
      }
    }
  } catch {
    lastRun = null;
  }
  return {
    enabled: missedFillMonitorEnabled(),
    intervalMs: missedFillIntervalMs(),
    ageSeconds: missedFillAgeSeconds(),
    lastRun,
  };
}

async function wasAlerted(invoiceId: string): Promise<boolean> {
  try {
    const db = getInvoiceDb();
    if (typeof db.kvGet !== "function") return false;
    return Boolean(await db.kvGet(`${MISSED_FILL_ALERTED_PREFIX}${invoiceId}`));
  } catch {
    return false;
  }
}

async function markAlerted(invoiceId: string, now: number): Promise<void> {
  try {
    await getInvoiceDb().kvSet(`${MISSED_FILL_ALERTED_PREFIX}${invoiceId}`, String(now));
  } catch {
    // A failed write can repeat one alert; it must not fail the run.
  }
}

function buildPayload(
  items: MissedFillItem[],
  now: number,
): { event: "missed_fill"; generatedAt: string; count: number; missedFills: MissedFillItem[]; text: string } {
  const list = items.map((item) => `- ${item.invoiceId} (${item.ageSeconds}s)`).join("\n");
  return {
    event: "missed_fill",
    generatedAt: new Date(now * 1000).toISOString(),
    count: items.length,
    missedFills: items,
    text: `Passport 402: ${items.length} missed fill${items.length === 1 ? "" : "s"}\n${list}`,
  };
}

/**
 * Run one missed-fill check. It reads the database, posts at most one webhook
 * request, and marks alerted invoices only after the webhook accepts the post.
 */
export async function runMissedFillCheck(
  options: MissedFillOptions = {},
): Promise<MissedFillRunSummary> {
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (maintenanceModeEnabled()) return skippedSummary("maintenance");
  const rawWebhook = webhookUrl();
  if (!rawWebhook) return skippedSummary("disabled");
  const webhook = validWebhookUrl(rawWebhook);
  if (!webhook) {
    const summary: MissedFillRunSummary = {
      ran: false,
      skipped: "invalid_config",
      scanned: 0,
      missed: 0,
      alerted: 0,
      message: "MISSED_FILL_WEBHOOK_URL is not a valid http(s) URL.",
    };
    await writeRunStatus(summary, now);
    return summary;
  }

  const db = getInvoiceDb();
  let lock: Awaited<ReturnType<typeof db.acquireLock>>;
  try {
    lock = await db.acquireLock(MISSED_FILL_LOCK_NAME, {
      ttlSeconds: MISSED_FILL_LOCK_TTL_SECONDS,
      now,
    });
  } catch (error) {
    const summary: MissedFillRunSummary = {
      ran: false,
      skipped: "error",
      scanned: 0,
      missed: 0,
      alerted: 0,
      message: `Could not read invoices: ${shortText(error)}`,
    };
    await writeRunStatus(summary, now);
    return summary;
  }
  if (!lock) return skippedSummary("running");

  try {
    const ageSeconds = options.ageSeconds ?? missedFillAgeSeconds();
    const invoices = await db.listInvoices(INVOICE_SCAN_LIMIT);
    const missed = invoices
      .filter((invoice) => isMissedFill(invoice, now, ageSeconds))
      .sort((a, b) => (a.proofAt ?? a.createdAt) - (b.proofAt ?? b.createdAt));
    const base = publicUrl();
    const pending: MissedFillItem[] = [];
    for (const invoice of missed) {
      if (await wasAlerted(invoice.id)) continue;
      pending.push({
        invoiceId: invoice.id,
        resource: invoice.resource,
        seller: invoice.seller,
        price6: invoice.price6,
        createdAt: invoice.createdAt,
        proofAt: invoice.proofAt,
        baseTx: invoice.baseTx,
        ageSeconds: Math.max(0, now - (invoice.proofAt ?? invoice.createdAt)),
        receiptUrl: base ? `${base}/receipt/${invoice.id}` : null,
      });
    }
    const items = pending.slice(0, MISSED_FILL_MAX_PER_RUN);
    if (items.length === 0) {
      const summary: MissedFillRunSummary = {
        ran: true,
        scanned: invoices.length,
        missed: missed.length,
        alerted: 0,
        message: null,
      };
      await writeRunStatus(summary, now);
      return summary;
    }

    const doFetch = options.fetchImpl ?? globalThis.fetch;
    if (!doFetch) {
      const summary: MissedFillRunSummary = {
        ran: true,
        scanned: invoices.length,
        missed: missed.length,
        alerted: 0,
        message: "No fetch implementation available for the webhook.",
      };
      await writeRunStatus(summary, now);
      return summary;
    }

    let ok = false;
    let message: string | null = null;
    try {
      const response = await doFetch(webhook, {
        method: "POST",
        headers: webhookRequestHeaders(),
        body: JSON.stringify(buildPayload(items, now)),
        signal: AbortSignal.timeout(10_000),
      });
      ok = response.ok;
      if (!ok) message = `Webhook returned HTTP ${response.status}.`;
      await response.body?.cancel().catch(() => undefined);
    } catch (error) {
      message = `Webhook request failed: ${shortText(error)}`;
    }

    if (ok) {
      for (const item of items) await markAlerted(item.invoiceId, now);
      console.log(`[missed-fill] alerted=${items.length} missed=${missed.length}`);
    }
    const summary: MissedFillRunSummary = {
      ran: true,
      scanned: invoices.length,
      missed: missed.length,
      alerted: ok ? items.length : 0,
      message,
    };
    await writeRunStatus(summary, now);
    return summary;
  } catch (error) {
    const summary: MissedFillRunSummary = {
      ran: false,
      skipped: "error",
      scanned: 0,
      missed: 0,
      alerted: 0,
      message: shortText(error),
    };
    await writeRunStatus(summary, now);
    return summary;
  } finally {
    await lock.release().catch(() => {});
  }
}

export interface MissedFillTestAlertSummary {
  ran: boolean;
  skipped?: MissedFillSkipped;
  event: "missed_fill_test" | null;
  message: string | null;
}

/**
 * Send one test alert to the configured webhook. It never reads or writes the
 * invoice database, so it creates no fake invoices and does not change monitor
 * status or alerted marks. Safe to run from the deployed operator route.
 */
export async function sendMissedFillTestAlert(
  options: { now?: number; fetchImpl?: typeof fetch } = {},
): Promise<MissedFillTestAlertSummary> {
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const rawWebhook = webhookUrl();
  if (!rawWebhook) {
    return {
      ran: false,
      skipped: "disabled",
      event: null,
      message: "MISSED_FILL_WEBHOOK_URL is not set; the monitor is off.",
    };
  }
  const webhook = validWebhookUrl(rawWebhook);
  if (!webhook) {
    return {
      ran: false,
      skipped: "invalid_config",
      event: null,
      message: "MISSED_FILL_WEBHOOK_URL is not a valid http(s) URL.",
    };
  }
  const doFetch = options.fetchImpl ?? globalThis.fetch;
  if (!doFetch) {
    return {
      ran: false,
      skipped: "error",
      event: null,
      message: "No fetch implementation available for the webhook.",
    };
  }
  const payload = {
    event: "missed_fill_test" as const,
    test: true,
    generatedAt: new Date(now * 1000).toISOString(),
    count: 0,
    missedFills: [],
    text: "Passport 402: test missed-fill alert. No invoice was created or changed.",
  };
  try {
    const response = await doFetch(webhook, {
      method: "POST",
      headers: webhookRequestHeaders(),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    const ok = response.ok;
    const message = ok ? null : `Webhook returned HTTP ${response.status}.`;
    await response.body?.cancel().catch(() => undefined);
    if (ok) console.log("[missed-fill] test alert sent");
    return { ran: true, event: "missed_fill_test", message };
  } catch (error) {
    return {
      ran: true,
      event: "missed_fill_test",
      message: `Webhook request failed: ${shortText(error)}`,
    };
  }
}

export interface StartMissedFillMonitorOptions {
  intervalMs?: number;
  initialDelayMs?: number;
  check?: () => Promise<unknown>;
}

/**
 * Start the single process timer. Call only from the Node server (instrumentation).
 * Returns a stop function. A second call reuses the running timer.
 */
export function startMissedFillMonitor(options: StartMissedFillMonitorOptions = {}): () => void {
  if (typeof window !== "undefined") return () => {};
  if (!missedFillMonitorEnabled() || maintenanceModeEnabled()) return () => {};
  const globals = globalThis as MissedFillGlobals;
  if (globals.__passportMissedFillTimers) return stopMissedFillMonitor;

  const intervalMs = Math.min(
    MAX_INTERVAL_MS,
    Math.max(MIN_INTERVAL_MS, Math.floor(options.intervalMs ?? missedFillIntervalMs())),
  );
  const run = (): void => {
    const check = options.check ?? (() => runMissedFillCheck());
    void check().catch((error) => {
      console.error(`[missed-fill] check failed: ${shortText(error)}`);
    });
  };
  const interval = setInterval(run, intervalMs);
  interval.unref?.();
  const initial = setTimeout(run, options.initialDelayMs ?? MISSED_FILL_INITIAL_DELAY_MS);
  initial.unref?.();
  globals.__passportMissedFillTimers = { interval, initial };
  return stopMissedFillMonitor;
}

export function stopMissedFillMonitor(): void {
  const globals = globalThis as MissedFillGlobals;
  const timers = globals.__passportMissedFillTimers;
  if (!timers) return;
  clearInterval(timers.interval);
  clearTimeout(timers.initial);
  globals.__passportMissedFillTimers = undefined;
}
