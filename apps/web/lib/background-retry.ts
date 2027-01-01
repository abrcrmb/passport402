/**
 * Server-only: bounded background retry for recent proof_received invoices.
 *
 * A delayed LayerZero payment should still settle and serve the report when
 * nobody is on the page. One sweep at a time across app instances (database
 * lease), at most 2 invoices per sweep, at most 5 attempts per invoice, at
 * least 45 s between attempts, and only invoices proven in the last 15
 * minutes. It uses the same server retry as the demo timeout path
 * (STELLAR_RETRY_KMS_KEY_ID or STELLAR_RETRY_SECRET, no owner key), never pays
 * again on Arbitrum, and stops on served, invalid, unpaid or missing config.
 */
import type { Invoice } from "@passport402/sdk";
import { getInvoiceDb } from "./db";
import { backgroundRetryEnabled, maintenanceModeEnabled, publicUrl } from "./env";
import { retryInvoiceDelivery, type RetryDeliveryResult } from "./retry-delivery";
import { retryExecutorConfigured } from "./retry-executor";
import { getRetryBudgetSnapshot } from "./retry-guard";

export const BACKGROUND_RETRY_INTERVAL_MS = 60_000;
export const BACKGROUND_RETRY_WINDOW_SECONDS = 15 * 60;
export const BACKGROUND_RETRY_MAX_ATTEMPTS = 5;
export const BACKGROUND_RETRY_MAX_PER_SWEEP = 2;
export const BACKGROUND_RETRY_MIN_SPACING_SECONDS = 45;
export const BACKGROUND_RETRY_LOCK_NAME = "background_retry";
/** Covers two worst-case invoice retries (verification, send, paid wait, serve) plus the guard. */
export const BACKGROUND_RETRY_LOCK_TTL_SECONDS = 300;
const BACKGROUND_RETRY_INITIAL_DELAY_MS = 15_000;
const STATE_KEY_PREFIX = "bg_retry:";
export const BACKGROUND_RETRY_STATUS_KEY = "bg_retry_status";
const INVOICE_SCAN_LIMIT = 200;
const MIN_INTERVAL_MS = 15_000;
const MAX_INTERVAL_MS = 3_600_000;

const TERMINAL_REASONS = new Set<RetryDeliveryResult["reason"]>([
  "not_configured",
  "invalid",
  "not_paid",
  "not_found",
]);

export type BackgroundRetryOutcome = "served" | "retry_later" | "stopped";

export interface BackgroundRetryItem {
  invoiceId: string;
  outcome: BackgroundRetryOutcome;
  reason: string;
  message: string;
  attempts: number;
  delivered: boolean;
  served: boolean;
}

export interface BackgroundRetrySummary {
  ran: boolean;
  skipped?: "disabled" | "maintenance" | "not_configured" | "running" | "budget";
  scanned: number;
  candidates: number;
  attempted: number;
  served: number;
  items: BackgroundRetryItem[];
}

export interface BackgroundRetrySweepStatus {
  at: number;
  atIso: string;
  ran: boolean;
  skipped: BackgroundRetrySummary["skipped"] | null;
  scanned: number;
  candidates: number;
  attempted: number;
  served: number;
  message: string | null;
  items: { invoiceId: string; outcome: BackgroundRetryOutcome; reason: string; attempts: number; served: boolean }[];
}

export interface BackgroundRetryStatus {
  enabled: boolean;
  configured: boolean;
  intervalMs: number;
  windowSeconds: number;
  maxAttempts: number;
  maxPerSweep: number;
  minSpacingSeconds: number;
  lastSweep: BackgroundRetrySweepStatus | null;
}

export interface BackgroundRetryOptions {
  now?: number;
  baseUrl?: string;
  maxPerSweep?: number;
  maxAttempts?: number;
  windowSeconds?: number;
  minSpacingSeconds?: number;
  waitForVerificationMs?: number;
}

interface RetryState {
  attempts: number;
  lastAttemptAt: number;
  stoppedReason?: string;
}

interface BackgroundRetryTimers {
  interval: ReturnType<typeof setInterval>;
  initial: ReturnType<typeof setTimeout>;
}

type BackgroundRetryGlobals = typeof globalThis & {
  __passportBackgroundRetryTimers?: BackgroundRetryTimers;
};

function skippedSummary(skipped: BackgroundRetrySummary["skipped"]): BackgroundRetrySummary {
  return { ran: false, skipped, scanned: 0, candidates: 0, attempted: 0, served: 0, items: [] };
}

function shortText(error: unknown): string {
  const secret = process.env.STELLAR_RETRY_SECRET;
  let text = error instanceof Error ? error.message : String(error);
  if (secret) text = text.split(secret).join("[redacted]");
  return text.replace(/\s+/g, " ").trim().slice(0, 240);
}

async function readRetryState(invoiceId: string): Promise<RetryState | null> {
  const db = getInvoiceDb();
  const raw = await db.kvGet(`${STATE_KEY_PREFIX}${invoiceId}`);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<RetryState>;
    const attempts = Number(value.attempts);
    const lastAttemptAt = Number(value.lastAttemptAt);
    if (!Number.isInteger(attempts) || attempts < 0 || !Number.isFinite(lastAttemptAt)) return null;
    return {
      attempts,
      lastAttemptAt,
      ...(typeof value.stoppedReason === "string" ? { stoppedReason: value.stoppedReason } : {}),
    };
  } catch {
    return null;
  }
}

async function writeRetryState(invoiceId: string, state: RetryState): Promise<void> {
  await getInvoiceDb().kvSet(`${STATE_KEY_PREFIX}${invoiceId}`, JSON.stringify(state));
}

async function writeSweepStatus(
  summary: BackgroundRetrySummary,
  at: number,
  message: string | null,
): Promise<void> {
  try {
    const db = getInvoiceDb();
    if (typeof db.kvSet !== "function") return;
    const lastSweep: BackgroundRetrySweepStatus = {
      at,
      atIso: new Date(at * 1000).toISOString(),
      ran: summary.ran,
      skipped: summary.skipped ?? null,
      scanned: summary.scanned,
      candidates: summary.candidates,
      attempted: summary.attempted,
      served: summary.served,
      message,
      items: summary.items.map((item) => ({
        invoiceId: item.invoiceId,
        outcome: item.outcome,
        reason: item.reason,
        attempts: item.attempts,
        served: item.served,
      })),
    };
    await db.kvSet(BACKGROUND_RETRY_STATUS_KEY, JSON.stringify(lastSweep));
  } catch {
    // Status is diagnostic only; never break a sweep.
  }
}

/** Read the last sweep status and the active sweep limits. */
export async function readBackgroundRetryStatus(): Promise<BackgroundRetryStatus> {
  let lastSweep: BackgroundRetrySweepStatus | null = null;
  try {
    const db = getInvoiceDb();
    const raw = typeof db.kvGet === "function" ? await db.kvGet(BACKGROUND_RETRY_STATUS_KEY) : undefined;
    if (raw) {
      const value = JSON.parse(raw) as Partial<BackgroundRetrySweepStatus>;
      if (typeof value.at === "number" && Number.isFinite(value.at)) {
        lastSweep = {
          at: value.at,
          atIso:
            typeof value.atIso === "string" ? value.atIso : new Date(value.at * 1000).toISOString(),
          ran: value.ran === true,
          skipped: typeof value.skipped === "string" ? value.skipped : null,
          scanned: Number(value.scanned) || 0,
          candidates: Number(value.candidates) || 0,
          attempted: Number(value.attempted) || 0,
          served: Number(value.served) || 0,
          message: typeof value.message === "string" ? value.message : null,
          items: Array.isArray(value.items)
            ? value.items
                .filter((item) => Boolean(item) && typeof item.invoiceId === "string")
                .map((item) => ({
                  invoiceId: item.invoiceId,
                  outcome: item.outcome,
                  reason: String(item.reason ?? ""),
                  attempts: Number(item.attempts) || 0,
                  served: item.served === true,
                }))
            : [],
        };
      }
    }
  } catch {
    lastSweep = null;
  }
  return {
    enabled: backgroundRetryEnabled() && !maintenanceModeEnabled(),
    configured: retryExecutorConfigured(),
    intervalMs: backgroundRetryIntervalMs(),
    windowSeconds: BACKGROUND_RETRY_WINDOW_SECONDS,
    maxAttempts: BACKGROUND_RETRY_MAX_ATTEMPTS,
    maxPerSweep: BACKGROUND_RETRY_MAX_PER_SWEEP,
    minSpacingSeconds: BACKGROUND_RETRY_MIN_SPACING_SECONDS,
    lastSweep,
  };
}

/** Only recent rows with a proven Arbitrum tx can be retried. */
function isRecentProofReceived(invoice: Invoice, now: number, windowSeconds: number): boolean {
  if (invoice.status !== "proof_received") return false;
  if (!invoice.baseTx) return false;
  const provenAt = invoice.proofAt ?? invoice.createdAt;
  return Number.isFinite(provenAt) && provenAt >= now - windowSeconds;
}

async function isEligible(
  invoice: Invoice,
  now: number,
  windowSeconds: number,
  maxAttempts: number,
  minSpacingSeconds: number,
): Promise<boolean> {
  if (!isRecentProofReceived(invoice, now, windowSeconds)) return false;
  const state = await readRetryState(invoice.id);
  if (!state) return true;
  if (state.stoppedReason) return false;
  if (state.attempts >= maxAttempts) return false;
  return now - state.lastAttemptAt >= minSpacingSeconds;
}

function baseUrlFor(options: BackgroundRetryOptions): string {
  if (options.baseUrl) return options.baseUrl;
  const configured = publicUrl();
  if (configured) return configured;
  const port = process.env.PORT || "3000";
  return `http://127.0.0.1:${port}`;
}

/**
 * Run one bounded retry sweep. Safe to call on a timer: overlapping calls and
 * sweeps on other app instances are skipped by a database lease, and each
 * invoice is limited by attempts, spacing and the time window.
 */
export async function runBackgroundRetrySweep(
  options: BackgroundRetryOptions = {},
): Promise<BackgroundRetrySummary> {
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (!backgroundRetryEnabled()) return skippedSummary("disabled");
  if (maintenanceModeEnabled()) return skippedSummary("maintenance");
  if (!retryExecutorConfigured()) {
    const summary = skippedSummary("not_configured");
    await writeSweepStatus(
      summary,
      now,
      "STELLAR_RETRY_SECRET or STELLAR_RETRY_KMS_KEY_ID is not set; background retry is off.",
    );
    return summary;
  }

  const db = getInvoiceDb();
  const lock = await db.acquireLock(BACKGROUND_RETRY_LOCK_NAME, {
    ttlSeconds: BACKGROUND_RETRY_LOCK_TTL_SECONDS,
    now,
  });
  if (!lock) return skippedSummary("running");
  try {
    // Spend guard first: skip the whole sweep when the executor is low or the cap is reached.
    let budgetOk = false;
    let budgetMessage: string | null = null;
    try {
      const budget = await getRetryBudgetSnapshot();
      budgetOk = budget.ok;
      budgetMessage = budget.ok ? null : (budget.message ?? "Retry spend guard blocked the sweep.");
    } catch (error) {
      budgetMessage = `Retry spend guard failed: ${shortText(error)}`;
    }
    if (!budgetOk) {
      const summary = skippedSummary("budget");
      await writeSweepStatus(summary, now, budgetMessage);
      return summary;
    }

    const windowSeconds = options.windowSeconds ?? BACKGROUND_RETRY_WINDOW_SECONDS;
    const maxAttempts = Math.max(1, options.maxAttempts ?? BACKGROUND_RETRY_MAX_ATTEMPTS);
    const maxPerSweep = Math.max(0, options.maxPerSweep ?? BACKGROUND_RETRY_MAX_PER_SWEEP);
    const minSpacingSeconds = Math.max(0, options.minSpacingSeconds ?? BACKGROUND_RETRY_MIN_SPACING_SECONDS);
    const baseUrl = baseUrlFor(options);

    const invoices = await db.listInvoices(INVOICE_SCAN_LIMIT);
    const eligibleFlags = await Promise.all(
      invoices.map((invoice) =>
        isEligible(invoice, now, windowSeconds, maxAttempts, minSpacingSeconds),
      ),
    );
    const eligible = invoices
      .filter((_, index) => eligibleFlags[index])
      .sort((a, b) => (a.proofAt ?? a.createdAt) - (b.proofAt ?? b.createdAt));
    const candidates = eligible.slice(0, maxPerSweep);

    const items: BackgroundRetryItem[] = [];
    let servedCount = 0;

    for (const invoice of candidates) {
      const state = (await readRetryState(invoice.id)) ?? { attempts: 0, lastAttemptAt: 0 };
      const attempts = state.attempts + 1;
      let result: RetryDeliveryResult | null = null;
      let failureText = "";
      try {
        result = await retryInvoiceDelivery({
          invoiceId: invoice.id,
          baseUrl,
          waitForVerificationMs: options.waitForVerificationMs ?? 0,
          source: "background",
        });
      } catch (error) {
        failureText = shortText(error);
      }

      const reason = result?.reason ?? "error";
      const message = result?.message ? shortText(result.message) : failureText;
      const served = result?.ok === true && result.served === true;
      const terminalReason = served
        ? "served"
        : result && TERMINAL_REASONS.has(result.reason)
          ? result.reason
          : attempts >= maxAttempts
            ? `max_attempts:${reason}`
            : null;
      await writeRetryState(invoice.id, {
        attempts,
        lastAttemptAt: now,
        ...(terminalReason ? { stoppedReason: terminalReason } : {}),
      });

      const outcome: BackgroundRetryOutcome = served ? "served" : terminalReason ? "stopped" : "retry_later";
      if (served) servedCount += 1;
      items.push({
        invoiceId: invoice.id,
        outcome,
        reason,
        message,
        attempts,
        delivered: result?.delivered === true,
        served,
      });
    }

    if (items.length > 0) {
      console.log(`[background-retry] attempted=${items.length} served=${servedCount}`);
    }
    const summary: BackgroundRetrySummary = {
      ran: true,
      scanned: invoices.length,
      candidates: eligible.length,
      attempted: items.length,
      served: servedCount,
      items,
    };
    await writeSweepStatus(
      summary,
      now,
      items.length > 0 ? `${items.length} attempted, ${servedCount} served.` : null,
    );
    return summary;
  } finally {
    await lock.release().catch(() => {});
  }
}

function readIntervalMs(): number {
  const value = Number(process.env.BACKGROUND_RETRY_INTERVAL_MS || BACKGROUND_RETRY_INTERVAL_MS);
  return Number.isFinite(value) && value > 0 ? value : BACKGROUND_RETRY_INTERVAL_MS;
}

function clampInterval(ms: number): number {
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.floor(ms)));
}

export function backgroundRetryIntervalMs(): number {
  return clampInterval(readIntervalMs());
}

export interface StartBackgroundRetryOptions {
  intervalMs?: number;
  initialDelayMs?: number;
  sweep?: () => Promise<unknown>;
}

/**
 * Start the single process timer. Call only from the Node server (instrumentation).
 * Returns a stop function. A second call reuses the running timer.
 */
export function startBackgroundRetry(options: StartBackgroundRetryOptions = {}): () => void {
  if (typeof window !== "undefined") return () => {};
  if (!backgroundRetryEnabled() || maintenanceModeEnabled()) return () => {};
  const globals = globalThis as BackgroundRetryGlobals;
  if (globals.__passportBackgroundRetryTimers) return stopBackgroundRetry;

  const intervalMs = clampInterval(options.intervalMs ?? backgroundRetryIntervalMs());
  const run = (): void => {
    const sweep = options.sweep ?? (() => runBackgroundRetrySweep());
    void sweep().catch((error) => {
      console.error(`[background-retry] sweep failed: ${shortText(error)}`);
    });
  };
  const interval = setInterval(run, intervalMs);
  interval.unref?.();
  const initial = setTimeout(run, options.initialDelayMs ?? BACKGROUND_RETRY_INITIAL_DELAY_MS);
  initial.unref?.();
  globals.__passportBackgroundRetryTimers = { interval, initial };
  return stopBackgroundRetry;
}

export function stopBackgroundRetry(): void {
  const globals = globalThis as BackgroundRetryGlobals;
  const timers = globals.__passportBackgroundRetryTimers;
  if (!timers) return;
  clearInterval(timers.interval);
  clearTimeout(timers.initial);
  globals.__passportBackgroundRetryTimers = undefined;
}
