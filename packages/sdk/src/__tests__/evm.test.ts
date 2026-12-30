import { describe, expect, it } from "vitest";
import { ROUTER_ABI, payForInvoice } from "../evm.ts";
import { ROUTER, SELLER, USDC } from "./helpers.ts";

const INVOICE_ID = "0x" + "22".repeat(32);
const PRIVATE_KEY = ("0x" + "11".repeat(32)) as `0x${string}`;

describe("PassportRouter ABI and lzFeeWei validation", () => {
  it("marks pay as payable", () => {
    const pay = ROUTER_ABI.find((entry) => entry.type === "function" && entry.name === "pay");
    expect(pay?.stateMutability).toBe("payable");
  });

  it("rejects a negative lzFeeWei before any RPC call", async () => {
    await expect(
      payForInvoice({
        privateKey: PRIVATE_KEY,
        router: ROUTER,
        usdc: USDC,
        invoiceId: INVOICE_ID,
        seller: SELLER,
        amount6: 250_000n,
        lzFeeWei: -1n,
      }),
    ).rejects.toThrow(/lzFeeWei must not be negative/);
  });
});
