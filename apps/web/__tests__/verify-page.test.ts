import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  invoice: null as Record<string, unknown> | null,
  verifyCalls: 0,
}));

vi.mock("@/lib/db", () => ({
  getInvoiceDb: () => ({
    getInvoice: async () => state.invoice,
  }),
}));

vi.mock("@passport402/sdk/stellar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@passport402/sdk/stellar")>();
  return {
    ...actual,
    createStellarReaderFromDeployment: vi.fn(() => ({})),
    verifyInvoiceOnChain: vi.fn(async (invoiceId: string) => {
      state.verifyCalls += 1;
      return {
        invoiceId,
        network: "testnet",
        settlement: "CDKD4VAEXPCL5SANXKTHTNBTYNC6VTL4CJTQ5XYXF6YRNCDSTBI5XTC4",
        checkedAt: "2026-12-30T00:00:00.000Z",
        isPaid: true,
        paid: true,
        payment: {
          invoiceId,
          seller: SELLER,
          amount7: 2_500_000n,
          payer: "0x" + "11".repeat(20),
          settledAt: 1_800_000_010,
        },
        settlementTx: PASSPORT_TX,
      };
    }),
  };
});

import VerifyPage from "../app/verify/page";

const INVOICE_ID = "0x" + "ab".repeat(32);
const SELLER = "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26";
const EXACT_TX = "ee".repeat(32);
const PASSPORT_TX = "cd".repeat(32);

function makeInvoice(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: INVOICE_ID,
    resource: "/api/premium/asset-report",
    seller: SELLER,
    price6: "250000",
    price7: "2500000",
    status: "served",
    createdAt: 1_800_000_000,
    proofAt: 1_800_000_010,
    paidAt: 1_800_000_010,
    servedAt: 1_800_000_020,
    baseTx: null,
    lzGuid: null,
    stellarTx: null,
    servedPayload: "{\"ok\":true}",
    ...overrides,
  };
}

async function renderVerify(): Promise<string> {
  const element = await VerifyPage({
    searchParams: Promise.resolve({ invoice: INVOICE_ID }),
  });
  return renderToStaticMarkup(element);
}

describe("/verify page", () => {
  beforeEach(() => {
    state.invoice = null;
    state.verifyCalls = 0;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("shows the exact-path receipt card and skips the contract read for an exact invoice", async () => {
    state.invoice = makeInvoice({ stellarTx: EXACT_TX });

    const html = await renderVerify();

    expect(html).toContain("x402 exact payment record");
    expect(html).toContain("Standard x402 exact (Stellar facilitator)");
    expect(html).toContain(EXACT_TX);
    expect(html).toContain("does not record exact payments");
    expect(html).not.toContain("Direct contract read");
    expect(html).not.toContain("Payment confirmed on Stellar");
    expect(state.verifyCalls).toBe(0);
  });

  it("shows the contract card and the receipt card for a passport invoice", async () => {
    state.invoice = makeInvoice({ baseTx: "0x" + "bb".repeat(32) });

    const html = await renderVerify();

    expect(state.verifyCalls).toBe(1);
    expect(html).toContain("Direct contract read");
    expect(html).toContain("Payment confirmed on Stellar");
    expect(html).toContain(PASSPORT_TX);
    expect(html).toContain("Seller receipt record");
    expect(html).toContain("Passport cross-chain (Arbitrum to Stellar)");
    expect(html).not.toContain("x402 exact payment record");
  });
});
