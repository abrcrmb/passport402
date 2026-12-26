import { describe, expect, it, vi } from "vitest";
import { runVerifyCli } from "../bin/passport-verify.ts";
import { normalizeInvoiceId, verifyInvoiceOnChain } from "../stellar.ts";
import { testDeployment } from "./helpers.ts";

const INVOICE_ID = "0x" + "ab".repeat(32);
const TX = "cd".repeat(32);
const SELLER = "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26";
const PAYMENT = {
  invoiceId: INVOICE_ID,
  seller: SELLER,
  amount7: 2_500_000n,
  payer: "0x" + "11".repeat(20),
  settledAt: 1798206311,
};

function makeReader(overrides: {
  isPaid?: () => Promise<boolean>;
  getPayment?: () => Promise<typeof PAYMENT | null>;
  settlementTx?: () => Promise<string | null>;
} = {}) {
  return {
    isPaid: vi.fn(overrides.isPaid ?? (async () => true)),
    getPayment: vi.fn(overrides.getPayment ?? (async () => PAYMENT)),
    settlementTx: vi.fn(overrides.settlementTx ?? (async () => TX)),
  };
}

describe("verifyInvoiceOnChain", () => {
  it("confirms a paid invoice and normalizes the ID", async () => {
    const reader = makeReader();
    const result = await verifyInvoiceOnChain(INVOICE_ID.slice(2).toUpperCase(), reader, {
      settlement: testDeployment.stellar.settlement,
    });
    expect(reader.isPaid).toHaveBeenCalledWith(INVOICE_ID);
    expect(reader.getPayment).toHaveBeenCalledWith(INVOICE_ID);
    expect(reader.settlementTx).toHaveBeenCalledWith(INVOICE_ID);
    expect(result).toMatchObject({
      invoiceId: INVOICE_ID,
      network: "testnet",
      settlement: testDeployment.stellar.settlement,
      isPaid: true,
      paid: true,
      payment: PAYMENT,
      settlementTx: TX,
    });
  });

  it("reports an unpaid invoice", async () => {
    const reader = makeReader({ isPaid: async () => false, getPayment: async () => null });
    const result = await verifyInvoiceOnChain(INVOICE_ID, reader, {
      settlement: testDeployment.stellar.settlement,
    });
    expect(result.isPaid).toBe(false);
    expect(result.paid).toBe(false);
    expect(result.payment).toBeNull();
  });

  it("does not confirm when is_paid is true but get_payment is empty", async () => {
    const reader = makeReader({ getPayment: async () => null });
    const result = await verifyInvoiceOnChain(INVOICE_ID, reader, {
      settlement: testDeployment.stellar.settlement,
    });
    expect(result.isPaid).toBe(true);
    expect(result.paid).toBe(false);
    expect(result.payment).toBeNull();
  });

  it("rejects an invalid invoice ID before reading the chain", async () => {
    const reader = makeReader();
    await expect(
      verifyInvoiceOnChain("0x1234", reader, { settlement: testDeployment.stellar.settlement }),
    ).rejects.toThrow(/32 bytes/);
    expect(reader.isPaid).not.toHaveBeenCalled();
    expect(normalizeInvoiceId(INVOICE_ID.toUpperCase())).toBe(INVOICE_ID);
  });

  it("keeps a paid result when the settlement tx lookup fails", async () => {
    const reader = makeReader({
      settlementTx: async () => {
        throw new Error("RPC event scan failed");
      },
    });
    const result = await verifyInvoiceOnChain(INVOICE_ID, reader, {
      settlement: testDeployment.stellar.settlement,
    });
    expect(result.paid).toBe(true);
    expect(result.settlementTx).toBeNull();
  });
});

describe("passport-verify CLI", () => {
  function deps(reader = makeReader()) {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out,
      err,
      args: {
        reader,
        deployment: testDeployment,
        stdout: (line: string) => out.push(line),
        stderr: (line: string) => err.push(line),
      },
    };
  }

  it("prints human output and exits 0 for a paid invoice", async () => {
    const { out, args } = deps();
    const code = await runVerifyCli([INVOICE_ID], args);
    expect(code).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("Status: paid on Stellar");
    expect(text).toContain(`Seller: ${SELLER}`);
    expect(text).toContain("Amount: 0.25 USDC (2500000 raw, 7 decimals)");
    expect(text).toContain(`https://stellar.expert/explorer/testnet/tx/${TX}`);
  });

  it("prints JSON with --json", async () => {
    const { out, args } = deps();
    const code = await runVerifyCli([INVOICE_ID, "--json"], args);
    expect(code).toBe(0);
    const parsed = JSON.parse(out.join("\n")) as {
      invoiceId: string;
      paid: boolean;
      isPaid: boolean;
      payment: { amount7: string; seller: string } | null;
      links: { contract: string; settlementTx: string | null };
    };
    expect(parsed.invoiceId).toBe(INVOICE_ID);
    expect(parsed.paid).toBe(true);
    expect(parsed.isPaid).toBe(true);
    expect(parsed.payment?.amount7).toBe("2500000");
    expect(parsed.payment?.seller).toBe(SELLER);
    expect(parsed.links.contract).toContain(testDeployment.stellar.settlement);
    expect(parsed.links.settlementTx).toContain(TX);
  });

  it("exits 1 for an unpaid invoice", async () => {
    const reader = makeReader({ isPaid: async () => false, getPayment: async () => null });
    const { out, args } = deps(reader);
    const code = await runVerifyCli([INVOICE_ID], args);
    expect(code).toBe(1);
    expect(out.join("\n")).toContain("Status: not paid on Stellar");
  });

  it("exits 1 for an invalid invoice ID and shows help", async () => {
    const { err, args } = deps();
    expect(await runVerifyCli(["0x1234"], args)).toBe(1);
    expect(err.join("\n")).toContain("32 bytes");

    const out: string[] = [];
    expect(await runVerifyCli(["--help"], { stdout: (line) => out.push(line) })).toBe(0);
    expect(out.join("\n")).toContain("passport-verify");
  });
});
