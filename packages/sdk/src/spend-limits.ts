/**
 * Buyer-side spend limits for passport-fetch.
 * Checks run before the client signs or pays. These are client guards, not contract rules.
 */
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type SpendLimitReason = "max_price" | "seller" | "router" | "daily_budget" | "limits" | "state";

export class PassportSpendLimitError extends Error {
  readonly reason: SpendLimitReason;

  constructor(reason: SpendLimitReason, message: string) {
    super(message);
    this.name = "PassportSpendLimitError";
    this.reason = reason;
  }
}

export interface PassportSpendLimits {
  /** Maximum price per request in raw 6-decimal USDC units. */
  maxPrice6?: bigint;
  /** Exact Stellar seller address allowed in the challenge. */
  allowedSeller?: string;
  /** Exact PassportRouter EVM address allowed in the challenge (case-insensitive). */
  allowedRouter?: string;
  /** Maximum total spend per UTC day in raw 6-decimal USDC units. */
  dailyBudget6?: bigint;
  /** Daily spend ledger path. Default: ~/.passport402/buyer-spend.json. */
  spendFile?: string;
  /** Clock override, mainly for tests. */
  now?: () => Date;
}

export interface SpendAuthorization {
  /** Remove a reserved daily-budget charge after a payment attempt fails before success. */
  release(): Promise<void>;
}

const USDC_DECIMALS = 1_000_000n;
const SELLER_PATTERN = /^[GC][A-Z2-7]{55}$/;
const ROUTER_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const LOCK_STALE_MS = 30_000;
const LOCK_TIMEOUT_MS = 5_000;

interface SpendState {
  version: 1;
  day: string;
  spent6: string;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

/** Format raw 6-decimal USDC units as a decimal string without floats. */
export function formatUsdc6(amount6: bigint): string {
  const negative = amount6 < 0n;
  const absolute = negative ? -amount6 : amount6;
  const whole = absolute / USDC_DECIMALS;
  const fraction = (absolute % USDC_DECIMALS).toString().padStart(6, "0").replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

export function defaultSpendFile(): string {
  return join(homedir(), ".passport402", "buyer-spend.json");
}

function resolveSpendFile(file?: string): string {
  if (file === undefined) return defaultSpendFile();
  const trimmed = file.trim();
  if (!trimmed) {
    throw new PassportSpendLimitError("limits", "spendFile must not be empty.");
  }
  return trimmed;
}

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function validateLimits(limits: PassportSpendLimits): void {
  if (limits.maxPrice6 !== undefined) {
    if (typeof limits.maxPrice6 !== "bigint" || limits.maxPrice6 < 0n) {
      throw new PassportSpendLimitError("limits", "maxPrice6 must be zero or greater.");
    }
  }
  if (limits.dailyBudget6 !== undefined) {
    if (typeof limits.dailyBudget6 !== "bigint" || limits.dailyBudget6 < 0n) {
      throw new PassportSpendLimitError("limits", "dailyBudget6 must be zero or greater.");
    }
  }
  if (limits.allowedSeller !== undefined) {
    const seller = limits.allowedSeller.trim();
    if (!SELLER_PATTERN.test(seller)) {
      throw new PassportSpendLimitError("limits", "allowedSeller must be a Stellar G... or C... address.");
    }
  }
  if (limits.allowedRouter !== undefined) {
    const router = limits.allowedRouter.trim();
    if (!ROUTER_PATTERN.test(router)) {
      throw new PassportSpendLimitError("limits", "allowedRouter must be a 0x-prefixed 20-byte EVM address.");
    }
  }
  if (limits.spendFile !== undefined && !limits.spendFile.trim()) {
    throw new PassportSpendLimitError("limits", "spendFile must not be empty.");
  }
}

async function readSpendState(path: string): Promise<SpendState | null> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw new PassportSpendLimitError("state", `Cannot read spend state file ${path}: ${errorMessage(error)}. Refusing to pay.`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new PassportSpendLimitError("state", `Spend state file ${path} is not valid JSON. Refusing to pay.`);
  }
  if (
    !isRecord(parsed) ||
    parsed.version !== 1 ||
    typeof parsed.day !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(parsed.day) ||
    typeof parsed.spent6 !== "string" ||
    !/^\d+$/.test(parsed.spent6)
  ) {
    throw new PassportSpendLimitError("state", `Spend state file ${path} has an invalid shape. Refusing to pay.`);
  }
  return { version: 1, day: parsed.day, spent6: parsed.spent6 };
}

async function writeSpendState(path: string, state: SpendState): Promise<void> {
  const directory = dirname(path);
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
  } catch (error) {
    throw new PassportSpendLimitError("state", `Cannot create spend state directory ${directory}: ${errorMessage(error)}. Refusing to pay.`);
  }

  const temporaryPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(state)}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, path);
  } catch (error) {
    await unlink(temporaryPath).catch(() => {});
    throw new PassportSpendLimitError("state", `Cannot write spend state file ${path}: ${errorMessage(error)}. Refusing to pay.`);
  }
}

async function acquireSpendLock(lockPath: string): Promise<() => Promise<void>> {
  const directory = dirname(lockPath);
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
  } catch (error) {
    throw new PassportSpendLimitError("state", `Cannot create spend state directory ${directory}: ${errorMessage(error)}. Refusing to pay.`);
  }

  const startedAt = Date.now();
  for (;;) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      await handle.close();
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        await unlink(lockPath).catch(() => {});
      };
    } catch (error) {
      if (errorCode(error) !== "EEXIST") {
        throw new PassportSpendLimitError("state", `Cannot lock spend state file ${lockPath}: ${errorMessage(error)}. Refusing to pay.`);
      }

      try {
        const info = await stat(lockPath);
        if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
          await unlink(lockPath).catch(() => {});
          continue;
        }
      } catch (statError) {
        if (errorCode(statError) === "ENOENT") continue;
      }

      if (Date.now() - startedAt > LOCK_TIMEOUT_MS) {
        throw new PassportSpendLimitError("state", `Spend state file ${lockPath} is locked by another process. Refusing to pay.`);
      }
      await delay(25);
    }
  }
}

async function reserveDailyBudget(
  limits: PassportSpendLimits,
  amount6: bigint,
  budget6: bigint,
): Promise<SpendAuthorization> {
  const path = resolveSpendFile(limits.spendFile);
  const day = utcDay((limits.now ?? (() => new Date()))());
  const lockPath = `${path}.lock`;
  const releaseLock = await acquireSpendLock(lockPath);

  let reserved = false;
  try {
    const existing = await readSpendState(path);
    const spent6 = existing && existing.day === day ? BigInt(existing.spent6) : 0n;
    if (spent6 + amount6 > budget6) {
      throw new PassportSpendLimitError(
        "daily_budget",
        `Daily budget ${formatUsdc6(budget6)} USDC would be exceeded: spent ${formatUsdc6(spent6)} USDC today, this payment is ${formatUsdc6(amount6)} USDC. Try again after 00:00 UTC.`,
      );
    }
    await writeSpendState(path, { version: 1, day, spent6: (spent6 + amount6).toString() });
    reserved = true;
  } finally {
    await releaseLock();
  }

  let released = false;
  return {
    release: async () => {
      if (released || !reserved) return;
      released = true;
      const releaseRollbackLock = await acquireSpendLock(lockPath);
      try {
        const current = await readSpendState(path);
        if (!current || current.day !== day) return;
        const currentSpent6 = BigInt(current.spent6);
        const nextSpent6 = currentSpent6 > amount6 ? currentSpent6 - amount6 : 0n;
        await writeSpendState(path, { version: 1, day, spent6: nextSpent6.toString() });
      } finally {
        await releaseRollbackLock();
      }
    },
  };
}

/**
 * Check buyer limits for one challenge and reserve daily budget before payment.
 * All checks fail closed: if the state cannot be read or written, payment stops.
 */
export async function authorizeSpend(input: {
  amount6: bigint;
  seller: string;
  /** PassportRouter address; omit for standard x402 Stellar exact payments. */
  router?: string;
  limits?: PassportSpendLimits;
}): Promise<SpendAuthorization> {
  const { amount6, seller, router, limits } = input;
  if (!limits) return { release: async () => {} };

  validateLimits(limits);

  if (limits.maxPrice6 !== undefined && amount6 > limits.maxPrice6) {
    throw new PassportSpendLimitError(
      "max_price",
      `Price ${formatUsdc6(amount6)} USDC is above the maximum price ${formatUsdc6(limits.maxPrice6)} USDC.`,
    );
  }
  if (limits.allowedSeller !== undefined && seller !== limits.allowedSeller.trim()) {
    throw new PassportSpendLimitError(
      "seller",
      `Seller ${seller} is not the allowed seller ${limits.allowedSeller.trim()}.`,
    );
  }
  if (
    limits.allowedRouter !== undefined &&
    router !== undefined &&
    router.toLowerCase() !== limits.allowedRouter.trim().toLowerCase()
  ) {
    throw new PassportSpendLimitError(
      "router",
      `Router ${router} is not the allowed router ${limits.allowedRouter.trim()}.`,
    );
  }

  if (limits.dailyBudget6 !== undefined) {
    return reserveDailyBudget(limits, amount6, limits.dailyBudget6);
  }
  return { release: async () => {} };
}
