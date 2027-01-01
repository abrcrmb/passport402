import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { auditSnapshotInvoices, buildAuditAlertPayload, validateAuditSnapshot } from "../chain-db-audit.ts";
import { buildPgBackup, buildPgOffsiteManifest } from "../lib/app-data.ts";

const ROUTER = "0x0fd2d7e0c0e6c0d2e2a4a3e1a0b1c2d3e4f5a6b7".replace("a6b7", "a6b7");
const BASE_TX = "0x" + "aa".repeat(32);
const STELLAR_TX = "bb".repeat(32);

function fetchMock(options: { arbStatus?: string; arbTo?: string; stellarSuccessful?: boolean; stellarStatus?: number; arbHttp?: number } = {}) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("rpc")) {
      if (options.arbHttp) return new Response("bad", { status: options.arbHttp });
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { status: options.arbStatus ?? "0x1", to: options.arbTo ?? ROUTER },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/transactions/")) {
      if (options.stellarStatus) return new Response("not found", { status: options.stellarStatus });
      return new Response(JSON.stringify({ successful: options.stellarSuccessful ?? true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`unexpected fetch ${url}`);
  }) as unknown as typeof fetch;
}

describe("chain-to-DB receipt audit", () => {
  it("passes a served cross-chain invoice with valid receipts", async () => {
    const result = await auditSnapshotInvoices(
      [{ id: "0x1", status: "served", base_tx: BASE_TX, stellar_tx: STELLAR_TX }],
      { fetchImpl: fetchMock(), rpcUrl: "https://rpc.test", horizonUrl: "https://horizon.test", router: ROUTER },
    );
    expect(result).toEqual({ ok: true, eligible: 1, checked: 1, issues: [] });
  });

  it("flags failed, missing and wrong-target transactions", async () => {
    const failed = await auditSnapshotInvoices(
      [{ id: "0x1", status: "served", base_tx: BASE_TX, stellar_tx: STELLAR_TX }],
      {
        fetchImpl: fetchMock({ arbStatus: "0x0", stellarSuccessful: false }),
        rpcUrl: "https://rpc.test",
        horizonUrl: "https://horizon.test",
        router: ROUTER,
      },
    );
    expect(failed.ok).toBe(false);
    expect(failed.issues.map((issue) => issue.code)).toEqual(["arb_tx_failed", "stellar_tx_failed"]);

    const wrong = await auditSnapshotInvoices(
      [{ id: "0x2", status: "served", base_tx: BASE_TX, stellar_tx: STELLAR_TX }],
      {
        fetchImpl: fetchMock({ arbTo: "0x" + "11".repeat(20) }),
        rpcUrl: "https://rpc.test",
        horizonUrl: "https://horizon.test",
        router: ROUTER,
      },
    );
    expect(wrong.issues.map((issue) => issue.code)).toEqual(["arb_tx_router_mismatch"]);

    const missing = await auditSnapshotInvoices(
      [{ id: "0x3", status: "served", base_tx: BASE_TX, stellar_tx: null }],
      { fetchImpl: fetchMock(), rpcUrl: "https://rpc.test", horizonUrl: "https://horizon.test", router: ROUTER },
    );
    expect(missing.issues.map((issue) => issue.code)).toEqual(["missing_stellar_tx"]);

    const none = await auditSnapshotInvoices(
      [{ id: "0x4", status: "served" }],
      { fetchImpl: fetchMock(), rpcUrl: "https://rpc.test", horizonUrl: "https://horizon.test", router: ROUTER },
    );
    expect(none.issues.map((issue) => issue.code)).toEqual(["missing_payment_tx"]);
  });

  it("rejects a tampered backup before reading invoices", () => {
    const snapshotId = "20270101T121225Z";
    const backup = buildPgBackup(
      { invoices: [], demo_runs: [], demo_ip_runs: [], kv: [] },
      new Date("2027-01-01T12:12:25.000Z"),
    );
    const backupBytes = Buffer.from(JSON.stringify(backup), "utf8");
    const manifest = buildPgOffsiteManifest({
      snapshotId,
      backup,
      bytes: backupBytes.length,
      sha256: createHash("sha256").update(backupBytes).digest("hex"),
    });
    expect(validateAuditSnapshot({ snapshotId, manifest, backup, backupBytes })).toEqual([]);
    const errors = validateAuditSnapshot({
      snapshotId,
      manifest,
      backup,
      backupBytes: Buffer.from("tampered", "utf8"),
    });
    expect(errors.join(" ")).toContain("SHA-256");
  });

  it("reports RPC and Horizon failures and respects the sample limit", async () => {
    const rows = Array.from({ length: 5 }, (_, index) => ({
      id: `0x${index}`,
      status: "served",
      base_tx: BASE_TX,
      stellar_tx: STELLAR_TX,
    }));
    const result = await auditSnapshotInvoices(rows, {
      fetchImpl: fetchMock({ arbHttp: 502, stellarStatus: 404 }),
      rpcUrl: "https://rpc.test",
      horizonUrl: "https://horizon.test",
      router: ROUTER,
      limit: 2,
    });
    expect(result.eligible).toBe(5);
    expect(result.checked).toBe(2);
    expect(result.issues.map((issue) => issue.code)).toEqual([
      "arb_rpc_http",
      "stellar_tx_missing",
      "arb_rpc_http",
      "stellar_tx_missing",
    ]);
    const payload = buildAuditAlertPayload(result, "20270101T121225Z");
    expect(payload.event).toBe("chain_db_audit");
    expect(payload.count).toBe(4);
    expect(payload.text).toContain("chain-to-DB audit issues");
    expect(buildAuditAlertPayload(result, null, { test: true }).test).toBe(true);
  });
});
