import { describe, expect, it } from "vitest";
import type { Invoice } from "@passport402/sdk";
import { buildReceipt, paymentPath } from "../lib/receipt";

const BASE = {
  id: "0x" + "11".repeat(32),
  resource: "/api/premium/asset-report",
  seller: "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26",
  price6: "250000",
  price7: "2500000",
  status: "served" as const,
  createdAt: 1_800_000_000,
  proofAt: 1_800_000_010,
  paidAt: 1_800_000_010,
  servedAt: 1_800_000_020,
  baseTx: null,
  lzGuid: null,
  stellarTx: null,
  servedPayload: null,
};

function invoice(overrides: Partial<Invoice>): Invoice {
  return { ...BASE, ...overrides };
}

describe("receipt payment path", () => {
  it("classifies a standard x402 exact payment by its Stellar tx only", () => {
    const row = invoice({ stellarTx: "aa".repeat(32) });
    expect(paymentPath(row)).toBe("exact");
    const receipt = buildReceipt(row);
    expect(receipt.path).toBe("exact");
    expect(receipt.links.base).toBeNull();
    expect(receipt.links.stellar).toContain("aa".repeat(32));
  });

  it("classifies a cross-chain passport payment by its Arbitrum tx or LayerZero GUID", () => {
    expect(paymentPath(invoice({ baseTx: "0x" + "bb".repeat(32) }))).toBe("passport");
    expect(paymentPath(invoice({ lzGuid: "0x" + "cc".repeat(32) }))).toBe("passport");
    expect(buildReceipt(invoice({ baseTx: "0x" + "bb".repeat(32) })).path).toBe("passport");
  });

  it("reports unknown when no payment transaction exists yet", () => {
    const row = invoice({ status: "challenged", proofAt: null, paidAt: null, servedAt: null });
    expect(paymentPath(row)).toBe("unknown");
    expect(buildReceipt(row).path).toBe("unknown");
  });
});
