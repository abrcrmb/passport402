import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";

const state = vi.hoisted(() => ({
  kv: new Map<string, string>(),
  failGet: false,
  failSet: false,
}));

vi.mock("../lib/db", () => ({
  getInvoiceDb: () => ({
    kvGet: async (key: string) => {
      if (state.failGet) throw new Error("database unavailable");
      return state.kv.get(key);
    },
    kvSet: async (key: string, value: string) => {
      if (state.failSet) throw new Error("database unavailable");
      state.kv.set(key, value);
    },
  }),
}));

import {
  RETRY_BUDGET_KEY,
  getRetryBudgetSnapshot,
  getRetryGuardConfig,
  reserveRetryBudget,
} from "../lib/retry-guard";

const XLM = 10_000_000n;
const EXECUTOR = Keypair.random().publicKey();
const OTHER = Keypair.random().publicKey();
const DAY = 1_800_000_000;
const DAY_ISO = new Date(DAY * 1000).toISOString().slice(0, 10);

const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
  Response.json({ balances: [{ asset_type: "native", balance: "25.0000000" }] }),
);

function seedBudget(attempts: number, spentStroops: bigint, day = DAY_ISO): void {
  state.kv.set(RETRY_BUDGET_KEY, JSON.stringify({ day, attempts, spentStroops: spentStroops.toString() }));
}

describe("retry spend guard", () => {
  beforeEach(() => {
    state.kv.clear();
    state.failGet = false;
    state.failSet = false;
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("STELLAR_RETRY_SECRET", "");
    vi.stubEnv("STELLAR_RETRY_KMS_KEY_ID", "");
    vi.stubEnv("RETRY_MAX_FEE_XLM", "");
    vi.stubEnv("RETRY_RESERVE_XLM", "");
    vi.stubEnv("RETRY_DAILY_SPEND_XLM", "");
    vi.stubEnv("RETRY_DAILY_ATTEMPTS", "");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("uses safe defaults for the fee cap, reserve, daily spend and daily attempts", () => {
    const config = getRetryGuardConfig();
    expect(config).toEqual({
      maxFeeStroops: 2n * XLM,
      reserveStroops: 5n * XLM,
      dailySpendStroops: 5n * XLM,
      dailyMaxAttempts: 20,
    });
  });

  it("falls back to defaults when env values are invalid", () => {
    vi.stubEnv("RETRY_MAX_FEE_XLM", "-1");
    vi.stubEnv("RETRY_RESERVE_XLM", "abc");
    vi.stubEnv("RETRY_DAILY_SPEND_XLM", "0");
    vi.stubEnv("RETRY_DAILY_ATTEMPTS", "many");
    const config = getRetryGuardConfig();
    expect(config.maxFeeStroops).toBe(2n * XLM);
    expect(config.reserveStroops).toBe(5n * XLM);
    expect(config.dailySpendStroops).toBe(5n * XLM);
    expect(config.dailyMaxAttempts).toBe(20);
  });

  it("reports ready with 25 XLM and caps the next fee at 2 XLM", async () => {
    const snapshot = await getRetryBudgetSnapshot({ executorAddress: EXECUTOR, now: DAY });
    expect(snapshot).toMatchObject({
      configured: true,
      address: EXECUTOR,
      ok: true,
      reason: null,
      balanceStroops: 25n * XLM,
      availableStroops: 20n * XLM,
      maxFeeStroops: 2n * XLM,
      maxNextFeeStroops: 2n * XLM,
      reserveStroops: 5n * XLM,
      dailySpendStroops: 5n * XLM,
      remainingSpendStroops: 5n * XLM,
      attempts: 0,
      dailyMaxAttempts: 20,
      day: DAY_ISO,
    });
  });

  it("limits the next fee to the balance above the reserve", async () => {
    const snapshot = await getRetryBudgetSnapshot({
      executorAddress: EXECUTOR,
      balanceStroops: 6n * XLM,
      now: DAY,
    });
    expect(snapshot.ok).toBe(true);
    expect(snapshot.availableStroops).toBe(1n * XLM);
    expect(snapshot.maxNextFeeStroops).toBe(1n * XLM);
  });

  it("blocks the retry at or below the 5 XLM reserve", async () => {
    const snapshot = await getRetryBudgetSnapshot({
      executorAddress: EXECUTOR,
      balanceStroops: 5n * XLM,
      now: DAY,
    });
    expect(snapshot.ok).toBe(false);
    expect(snapshot.reason).toBe("low_balance");
    expect(snapshot.message).toContain("reserve");
    expect(snapshot.maxNextFeeStroops).toBe(0n);
  });

  it("fails closed when the Horizon balance cannot be read", async () => {
    fetchMock.mockResolvedValueOnce(new Response("down", { status: 503 }));
    const snapshot = await getRetryBudgetSnapshot({ executorAddress: EXECUTOR, now: DAY });
    expect(snapshot.ok).toBe(false);
    expect(snapshot.reason).toBe("balance_unavailable");
    expect(snapshot.maxNextFeeStroops).toBe(0n);
  });

  it("reads the executor balance from Horizon when the key env is valid", async () => {
    const kp = Keypair.random();
    vi.stubEnv("STELLAR_RETRY_SECRET", kp.secret());
    const snapshot = await getRetryBudgetSnapshot({ now: DAY });
    expect(snapshot).toMatchObject({ ok: true, configured: true, address: kp.publicKey() });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(`/accounts/${kp.publicKey()}`);
  });

  it("blocks with not_configured when the key is missing", async () => {
    const snapshot = await getRetryBudgetSnapshot({ now: DAY });
    expect(snapshot).toMatchObject({
      ok: false,
      configured: false,
      reason: "not_configured",
      maxNextFeeStroops: 0n,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks with invalid_key when the key is malformed", async () => {
    vi.stubEnv("STELLAR_RETRY_SECRET", "not-a-secret");
    const snapshot = await getRetryBudgetSnapshot({ now: DAY });
    expect(snapshot).toMatchObject({ ok: false, configured: false, reason: "invalid_key" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks after the daily attempt cap and resets at 00:00 UTC", async () => {
    seedBudget(20, 0n);
    const blocked = await getRetryBudgetSnapshot({
      executorAddress: EXECUTOR,
      balanceStroops: 25n * XLM,
      now: DAY,
    });
    expect(blocked).toMatchObject({ ok: false, reason: "daily_attempts", attempts: 20 });
    expect(blocked.maxNextFeeStroops).toBe(0n);

    const nextDay = await getRetryBudgetSnapshot({
      executorAddress: EXECUTOR,
      balanceStroops: 25n * XLM,
      now: DAY + 24 * 60 * 60,
    });
    expect(nextDay).toMatchObject({ ok: true, attempts: 0, spentStroops: 0n });
  });

  it("blocks when the daily spend cap is used up", async () => {
    seedBudget(1, 5n * XLM);
    const snapshot = await getRetryBudgetSnapshot({
      executorAddress: EXECUTOR,
      balanceStroops: 25n * XLM,
      now: DAY,
    });
    expect(snapshot).toMatchObject({ ok: false, reason: "daily_spend", remainingSpendStroops: 0n });
    expect(snapshot.maxNextFeeStroops).toBe(0n);
  });

  it("limits the next fee to what is left of the daily spend cap", async () => {
    seedBudget(1, 4n * XLM);
    const snapshot = await getRetryBudgetSnapshot({
      executorAddress: EXECUTOR,
      balanceStroops: 25n * XLM,
      now: DAY,
    });
    expect(snapshot.ok).toBe(true);
    expect(snapshot.remainingSpendStroops).toBe(1n * XLM);
    expect(snapshot.maxNextFeeStroops).toBe(1n * XLM);
  });

  it("reserves an attempt and its fee against the daily budget", async () => {
    expect(await reserveRetryBudget({ feeStroops: 200_000n, now: DAY })).toEqual({ ok: true });
    const after = JSON.parse(state.kv.get(RETRY_BUDGET_KEY) as string) as Record<string, unknown>;
    expect(after).toEqual({ day: DAY_ISO, attempts: 1, spentStroops: "200000" });

    const second = await reserveRetryBudget({ feeStroops: 200_000n, now: DAY });
    expect(second).toEqual({ ok: true });
    const stored = JSON.parse(state.kv.get(RETRY_BUDGET_KEY) as string) as Record<string, unknown>;
    expect(stored).toEqual({ day: DAY_ISO, attempts: 2, spentStroops: "400000" });
  });

  it("refuses to reserve when the fee would exceed the daily spend cap", async () => {
    seedBudget(1, 4n * XLM);
    const result = await reserveRetryBudget({ feeStroops: 2n * XLM, now: DAY });
    expect(result).toMatchObject({ ok: false, reason: "daily_spend" });
    const stored = JSON.parse(state.kv.get(RETRY_BUDGET_KEY) as string) as Record<string, unknown>;
    expect(stored).toMatchObject({ attempts: 1, spentStroops: String(4n * XLM) });
  });

  it("refuses to reserve after the daily attempt cap", async () => {
    seedBudget(20, 0n);
    const result = await reserveRetryBudget({ feeStroops: 100n, now: DAY });
    expect(result).toMatchObject({ ok: false, reason: "daily_attempts" });
  });

  it("resets the stored budget on a new UTC day", async () => {
    seedBudget(5, 1n * XLM);
    const result = await reserveRetryBudget({ feeStroops: 200_000n, now: DAY + 24 * 60 * 60 });
    expect(result).toEqual({ ok: true });
    const stored = JSON.parse(state.kv.get(RETRY_BUDGET_KEY) as string) as Record<string, unknown>;
    expect(stored).toMatchObject({ attempts: 1, spentStroops: "200000" });
    expect(stored.day).not.toBe(DAY_ISO);
  });

  it("reports the spend used after a reservation", async () => {
    await reserveRetryBudget({ feeStroops: 2n * XLM, now: DAY });
    const snapshot = await getRetryBudgetSnapshot({
      executorAddress: EXECUTOR,
      balanceStroops: 25n * XLM,
      now: DAY,
    });
    expect(snapshot).toMatchObject({
      ok: true,
      attempts: 1,
      spentStroops: 2n * XLM,
      remainingSpendStroops: 3n * XLM,
      maxNextFeeStroops: 2n * XLM,
    });
  });

  it("fails closed when budget state cannot be read or written", async () => {
    state.failGet = true;
    const snapshot = await getRetryBudgetSnapshot({
      executorAddress: EXECUTOR,
      balanceStroops: 25n * XLM,
      now: DAY,
    });
    expect(snapshot).toMatchObject({
      ok: false,
      reason: "state_unavailable",
      maxNextFeeStroops: 0n,
    });
    expect(snapshot.message).toContain("could not be read");
    expect(await reserveRetryBudget({ feeStroops: 100n, now: DAY })).toMatchObject({
      ok: false,
      reason: "state_unavailable",
    });

    state.failGet = false;
    state.failSet = true;
    expect(await reserveRetryBudget({ feeStroops: 100n, now: DAY })).toMatchObject({
      ok: false,
      reason: "state_unavailable",
    });
  });

  it("fails closed when stored budget state is corrupt", async () => {
    state.kv.set(RETRY_BUDGET_KEY, "{broken");
    const snapshot = await getRetryBudgetSnapshot({
      executorAddress: EXECUTOR,
      balanceStroops: 25n * XLM,
      now: DAY,
    });
    expect(snapshot).toMatchObject({ ok: false, reason: "state_unavailable" });
    expect(snapshot.message).toContain("not valid JSON");

    state.kv.set(RETRY_BUDGET_KEY, JSON.stringify({ day: DAY_ISO, attempts: -1, spentStroops: "0" }));
    const invalidShape = await getRetryBudgetSnapshot({
      executorAddress: EXECUTOR,
      balanceStroops: 25n * XLM,
      now: DAY,
    });
    expect(invalidShape).toMatchObject({ ok: false, reason: "state_unavailable" });
  });

  it("uses the configured executor address without reading env", async () => {
    const snapshot = await getRetryBudgetSnapshot({
      executorAddress: OTHER,
      balanceStroops: 10n * XLM,
      now: DAY,
    });
    expect(snapshot.configured).toBe(true);
    expect(snapshot.address).toBe(OTHER);
    expect(snapshot.ok).toBe(true);
  });
});

describe("xlmToStroops via guard config", () => {
  it("accepts decimal XLM env values", () => {
    vi.stubEnv("RETRY_MAX_FEE_XLM", "0.0000001");
    vi.stubEnv("RETRY_RESERVE_XLM", "7.5");
    vi.stubEnv("RETRY_DAILY_SPEND_XLM", "12.25");
    vi.stubEnv("RETRY_DAILY_ATTEMPTS", "7");
    const config = getRetryGuardConfig();
    expect(config.maxFeeStroops).toBe(1n);
    expect(config.reserveStroops).toBe(75_000_000n);
    expect(config.dailySpendStroops).toBe(122_500_000n);
    expect(config.dailyMaxAttempts).toBe(7);
    vi.unstubAllEnvs();
  });
});
