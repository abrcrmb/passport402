import { describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script has no type declarations
import { buildLiveCheckAlertPayload, evaluateLiveCheck } from "../live-payment-check.mjs";

const INVOICE_ID = "0x" + "11".repeat(32);
const BASE_TX = "0x" + "aa".repeat(32);
const LZ_GUID = "0x" + "bb".repeat(32);
const STELLAR_TX = "cc".repeat(32);

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    healthStatus: 200,
    health: { ok: true, network: "testnet", errors: [] },
    runStatus: 200,
    runBody: {
      ok: true,
      status: 200,
      resource: "/api/premium/latest-ledger",
      invoiceId: INVOICE_ID,
      baseTx: BASE_TX,
      lzGuid: LZ_GUID,
      stellarTx: STELLAR_TX,
      body: { network: "testnet", ledger: 1 },
    },
    receiptStatus: 200,
    receiptBody: {
      status: "served",
      baseTx: BASE_TX,
      stellarTx: STELLAR_TX,
      payload: { network: "testnet" },
    },
    elapsedMs: 25_000,
    maxSeconds: 90,
    ...overrides,
  };
}

describe("live payment check", () => {
  it("passes for a complete testnet payment and receipt", () => {
    const result = evaluateLiveCheck(validInput());
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.slow).toBe(false);
    expect(result.invoiceId).toBe(INVOICE_ID);
  });

  it("fails for bad health, missing receipt, wrong network or mismatched tx", () => {
    expect(evaluateLiveCheck(validInput({ health: { ok: false, network: "testnet" } })).errors.join(" ")).toContain(
      "health is not OK",
    );
    expect(evaluateLiveCheck(validInput({ healthStatus: 503, health: null })).errors.join(" ")).toContain("HTTP 503");
    expect(evaluateLiveCheck(validInput({ receiptStatus: 404, receiptBody: null })).errors.join(" ")).toContain(
      "HTTP 404",
    );
    expect(
      evaluateLiveCheck(validInput({ runBody: { ...validInput().runBody, body: { network: "mainnet" } } })).errors.join(
        " ",
      ),
    ).toContain("payload network");
    expect(
      evaluateLiveCheck(validInput({ receiptBody: { ...validInput().receiptBody, baseTx: "0x" + "00".repeat(32) } }))
        .errors.join(" "),
    ).toContain("baseTx does not match");
  });

  it("marks a slow successful flow as not ok", () => {
    const result = evaluateLiveCheck(validInput({ elapsedMs: 91_000 }));
    expect(result.ok).toBe(false);
    expect(result.slow).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it("builds alert payloads without secrets", () => {
    const slow = evaluateLiveCheck(validInput({ elapsedMs: 91_000 }));
    const payload = buildLiveCheckAlertPayload(slow, { testBaseUrl: "https://example.test" });
    expect(payload.event).toBe("live_payment_check");
    expect(payload.slow).toBe(true);
    expect(payload.count).toBe(1);
    expect(payload.text).toContain("slow");
    expect(JSON.stringify(payload)).not.toContain("token");
    const test = buildLiveCheckAlertPayload(null, { test: true });
    expect(test.event).toBe("live_payment_check_test");
    expect(test.test).toBe(true);
  });
});
