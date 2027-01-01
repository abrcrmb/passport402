/**
 * Server-only spend guard for the dedicated retry executor.
 *
 * Limits:
 * - per-retry fee ceiling (RETRY_MAX_FEE_XLM, default 2 XLM)
 * - executor XLM reserve (RETRY_RESERVE_XLM, default 5 XLM)
 * - daily spend cap (RETRY_DAILY_SPEND_XLM, default 5 XLM)
 * - daily sent-attempt cap (RETRY_DAILY_ATTEMPTS, default 20)
 *
 * The guard fails closed when the key is missing, invalid, or the Horizon
 * balance cannot be read. Daily state is kept in the shared kv table under
 * `retry_budget` and resets at 00:00 UTC.
 */
import { getInvoiceDb } from "./db";
import { resolveRetryExecutorSigner } from "./retry-executor";
import { formatUnits } from "./format";
import { readXlmBalance, xlmToStroops } from "./stellar-balance";

export const RETRY_FEE_CAP_XLM_DEFAULT = "2";
export const RETRY_RESERVE_XLM_DEFAULT = "5";
export const RETRY_DAILY_SPEND_XLM_DEFAULT = "5";
export const RETRY_DAILY_ATTEMPTS_DEFAULT = 20;
export const RETRY_BUDGET_KEY = "retry_budget";
const MIN_FEE_STROOPS = 100n;

export type RetryBudgetReason =
  | "not_configured"
  | "invalid_key"
  | "balance_unavailable"
  | "state_unavailable"
  | "low_balance"
  | "daily_attempts"
  | "daily_spend";

export interface RetryGuardConfig {
  maxFeeStroops: bigint;
  reserveStroops: bigint;
  dailySpendStroops: bigint;
  dailyMaxAttempts: number;
}

export interface RetryBudgetState {
  day: string;
  attempts: number;
  spentStroops: bigint;
}

export interface RetryBudgetSnapshot {
  configured: boolean;
  address: string | null;
  ok: boolean;
  reason: RetryBudgetReason | null;
  message: string | null;
  error: string | null;
  balanceStroops: bigint;
  maxFeeStroops: bigint;
  reserveStroops: bigint;
  dailySpendStroops: bigint;
  spentStroops: bigint;
  remainingSpendStroops: bigint;
  availableStroops: bigint;
  maxNextFeeStroops: bigint;
  dailyMaxAttempts: number;
  attempts: number;
  day: string;
}

function xlmEnv(name: string, fallback: string): bigint {
  const raw = (process.env[name] || fallback).trim();
  try {
    const value = xlmToStroops(raw);
    return value > 0n ? value : xlmToStroops(fallback);
  } catch {
    return xlmToStroops(fallback);
  }
}

export function getRetryGuardConfig(): RetryGuardConfig {
  const attemptsRaw = Number(process.env.RETRY_DAILY_ATTEMPTS || RETRY_DAILY_ATTEMPTS_DEFAULT);
  const dailyMaxAttempts =
    Number.isFinite(attemptsRaw) && attemptsRaw > 0
      ? Math.floor(attemptsRaw)
      : RETRY_DAILY_ATTEMPTS_DEFAULT;
  return {
    maxFeeStroops: xlmEnv("RETRY_MAX_FEE_XLM", RETRY_FEE_CAP_XLM_DEFAULT),
    reserveStroops: xlmEnv("RETRY_RESERVE_XLM", RETRY_RESERVE_XLM_DEFAULT),
    dailySpendStroops: xlmEnv("RETRY_DAILY_SPEND_XLM", RETRY_DAILY_SPEND_XLM_DEFAULT),
    dailyMaxAttempts,
  };
}

function utcDay(nowSeconds: number): string {
  return new Date(nowSeconds * 1000).toISOString().slice(0, 10);
}

function formatXlm(stroops: bigint): string {
  return formatUnits(stroops, 7, 3);
}

async function readBudgetState(nowSeconds: number): Promise<RetryBudgetState> {
  const day = utcDay(nowSeconds);
  const fresh: RetryBudgetState = { day, attempts: 0, spentStroops: 0n };
  const db = getInvoiceDb();
  if (typeof db.kvGet !== "function") return fresh;
  let raw: string | undefined;
  try {
    raw = await db.kvGet(RETRY_BUDGET_KEY);
  } catch {
    throw new Error("Retry budget state could not be read; not sending.");
  }
  if (!raw) return fresh;
  let value: { day?: unknown; attempts?: unknown; spentStroops?: unknown };
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    value = parsed as { day?: unknown; attempts?: unknown; spentStroops?: unknown };
  } catch {
    throw new Error("Retry budget state is not valid JSON; not sending.");
  }
  if (value.day !== day) return fresh;
  const attempts = Number(value.attempts);
  const spentText = typeof value.spentStroops === "string" ? value.spentStroops : "0";
  if (!Number.isInteger(attempts) || attempts < 0 || !/^\d+$/.test(spentText)) {
    throw new Error("Retry budget state has an invalid shape; not sending.");
  }
  return { day, attempts, spentStroops: BigInt(spentText) };
}

async function writeBudgetState(state: RetryBudgetState): Promise<void> {
  const db = getInvoiceDb();
  if (typeof db.kvSet !== "function") return;
  try {
    await db.kvSet(
      RETRY_BUDGET_KEY,
      JSON.stringify({
        day: state.day,
        attempts: state.attempts,
        spentStroops: state.spentStroops.toString(),
      }),
    );
  } catch {
    throw new Error("Retry budget state could not be written; not sending.");
  }
}

/** Read the executor balance and daily budget, then report whether a retry can send. */
export async function getRetryBudgetSnapshot(
  options: { executorAddress?: string | null; balanceStroops?: bigint; now?: number } = {},
): Promise<RetryBudgetSnapshot> {
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const config = getRetryGuardConfig();
  const day = utcDay(now);
  let state: RetryBudgetState;
  let stateError: string | null = null;
  try {
    state = await readBudgetState(now);
  } catch (error) {
    stateError = error instanceof Error ? error.message : String(error);
    state = { day, attempts: 0, spentStroops: 0n };
  }
  const remainingSpendStroops =
    state.spentStroops >= config.dailySpendStroops ? 0n : config.dailySpendStroops - state.spentStroops;

  let address = options.executorAddress ?? null;
  let configured = Boolean(address);
  let invalidKey = false;
  let resolutionMessage: string | null = null;
  if (!address) {
    const resolved = await resolveRetryExecutorSigner();
    if (resolved.ok) {
      address = resolved.signer.publicKey;
      configured = true;
    } else {
      configured = false;
      invalidKey = resolved.reason === "invalid_key";
      resolutionMessage = resolved.message;
    }
  }

  let balanceStroops = options.balanceStroops ?? 0n;
  let balanceRead = options.balanceStroops !== undefined;
  let error: string | null = null;
  if (configured && address && !balanceRead) {
    try {
      balanceStroops = await readXlmBalance(address);
      balanceRead = true;
    } catch (readError) {
      error = readError instanceof Error ? readError.message : String(readError);
    }
  }

  const availableStroops = balanceStroops > config.reserveStroops ? balanceStroops - config.reserveStroops : 0n;
  let reason: RetryBudgetReason | null = null;
  let message: string | null = null;
  if (!configured) {
    reason = invalidKey ? "invalid_key" : "not_configured";
    message =
      resolutionMessage ??
      (invalidKey
        ? "STELLAR_RETRY_SECRET is not a valid Stellar secret key."
        : "Server retry is not configured. Set STELLAR_RETRY_KMS_KEY_ID or STELLAR_RETRY_SECRET.");
  } else if (stateError) {
    reason = "state_unavailable";
    message = stateError;
  } else if (error || !balanceRead) {
    reason = "balance_unavailable";
    message = `Retry executor balance could not be read; not sending. ${error ?? ""}`.trim();
  } else if (balanceStroops <= config.reserveStroops + MIN_FEE_STROOPS) {
    reason = "low_balance";
    message = `Retry executor XLM is at or below the ${formatXlm(config.reserveStroops)} XLM reserve. Top up the executor; not sending.`;
  } else if (state.attempts >= config.dailyMaxAttempts) {
    reason = "daily_attempts";
    message = `Daily retry attempt limit reached (${config.dailyMaxAttempts} attempts). Try again after 00:00 UTC.`;
  } else if (remainingSpendStroops < MIN_FEE_STROOPS) {
    reason = "daily_spend";
    message = `Daily retry spend limit reached (${formatXlm(config.dailySpendStroops)} XLM). Try again after 00:00 UTC.`;
  }

  const feeCandidates = [config.maxFeeStroops, availableStroops, remainingSpendStroops];
  let maxNextFeeStroops = feeCandidates.reduce((low, value) => (value < low ? value : low));
  if (!reason && maxNextFeeStroops < MIN_FEE_STROOPS) {
    reason = "daily_spend";
    message = `Daily retry spend limit leaves less than the base fee. Try again after 00:00 UTC.`;
  }
  if (reason) maxNextFeeStroops = 0n;

  return {
    configured,
    address,
    ok: reason === null,
    reason,
    message,
    error,
    balanceStroops,
    maxFeeStroops: config.maxFeeStroops,
    reserveStroops: config.reserveStroops,
    dailySpendStroops: config.dailySpendStroops,
    spentStroops: state.spentStroops,
    remainingSpendStroops,
    availableStroops,
    maxNextFeeStroops,
    dailyMaxAttempts: config.dailyMaxAttempts,
    attempts: state.attempts,
    day,
  };
}

/** Reserve one retry attempt and its fee bid against today's budget. */
export async function reserveRetryBudget(input: {
  feeStroops: bigint;
  now?: number;
}): Promise<{ ok: true } | { ok: false; reason: RetryBudgetReason; message: string }> {
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const config = getRetryGuardConfig();
  let state: RetryBudgetState;
  try {
    state = await readBudgetState(now);
  } catch (error) {
    return {
      ok: false,
      reason: "state_unavailable",
      message: error instanceof Error ? error.message : "Retry budget state could not be read; not sending.",
    };
  }
  if (state.attempts >= config.dailyMaxAttempts) {
    return {
      ok: false,
      reason: "daily_attempts",
      message: `Daily retry attempt limit reached (${config.dailyMaxAttempts} attempts). Try again after 00:00 UTC.`,
    };
  }
  if (state.spentStroops + input.feeStroops > config.dailySpendStroops) {
    return {
      ok: false,
      reason: "daily_spend",
      message: `Daily retry spend limit (${formatXlm(config.dailySpendStroops)} XLM) would be exceeded. Try again after 00:00 UTC.`,
    };
  }
  try {
    await writeBudgetState({
      day: utcDay(now),
      attempts: state.attempts + 1,
      spentStroops: state.spentStroops + input.feeStroops,
    });
  } catch (error) {
    return {
      ok: false,
      reason: "state_unavailable",
      message: error instanceof Error ? error.message : "Retry budget state could not be written; not sending.",
    };
  }
  return { ok: true };
}
