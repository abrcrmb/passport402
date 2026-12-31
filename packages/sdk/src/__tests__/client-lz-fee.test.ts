import { beforeEach, describe, expect, it, vi } from "vitest";
import { privateKeyToAccount } from "viem/accounts";

const payMock = vi.hoisted(() =>
  vi.fn(async () => ({ txHash: "0x" + "ab".repeat(32), approved: false, account: "0x" + "11".repeat(20) })),
);
const quoteMock = vi.hoisted(() => vi.fn(async () => 0n));

vi.mock("../evm.ts", () => ({
  payForInvoice: payMock,
  quotePay: quoteMock,
}));

import { PAYMENT_REQUIRED_HEADER, PAYMENT_SIGNATURE_HEADER } from "../challenge.ts";
import { passportFetch } from "../client.ts";
import { challengeFor, jsonResponse, SELLER, testDeployment } from "./helpers.ts";

const URL_UNDER_TEST = "http://localhost/api/premium/asset-report";
const INVOICE_ID = "0x00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const PRIVATE_KEY = ("0x" + "11".repeat(32)) as `0x${string}`;

function challengeFetch(): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/api/passport/receipt/")) {
      return jsonResponse({ invoiceId: INVOICE_ID, status: "served" });
    }
    const headers = new Headers(init?.headers);
    if (!headers.get(PAYMENT_SIGNATURE_HEADER)) {
      const challenge = challengeFor(INVOICE_ID, URL_UNDER_TEST);
      return jsonResponse(
        { invoiceId: INVOICE_ID, receipt: `/api/passport/receipt/${INVOICE_ID}` },
        402,
        { [PAYMENT_REQUIRED_HEADER]: challenge.header },
      );
    }
    return jsonResponse({ data: "served" }, 200);
  }) as unknown as typeof fetch;
}

describe("passportFetch lzFeeWei pass-through", () => {
  beforeEach(() => {
    payMock.mockClear();
    quoteMock.mockClear();
  });

  it("passes lzFeeWei to payForInvoice when built-in payment is used", async () => {
    const result = await passportFetch(URL_UNDER_TEST, {
      fetchImpl: challengeFetch(),
      privateKey: PRIVATE_KEY,
      deployment: testDeployment,
      lzFeeWei: 12_345n,
      pollIntervalMs: 1,
      timeoutSeconds: 5,
    });

    expect(result.status).toBe(200);
    expect(quoteMock).not.toHaveBeenCalled();
    expect(payMock).toHaveBeenCalledTimes(1);
    expect(payMock).toHaveBeenCalledWith(
      expect.objectContaining({
        invoiceId: INVOICE_ID,
        amount6: 250_000n,
        lzFeeWei: 12_345n,
      }),
    );
  });

  it("quotes the fee before paying when lzFeeWei is quote", async () => {
    quoteMock.mockResolvedValueOnce(987_654n);
    const payer = privateKeyToAccount(PRIVATE_KEY);

    const result = await passportFetch(URL_UNDER_TEST, {
      fetchImpl: challengeFetch(),
      privateKey: PRIVATE_KEY,
      deployment: testDeployment,
      lzFeeWei: "quote",
      pollIntervalMs: 1,
      timeoutSeconds: 5,
    });

    expect(result.status).toBe(200);
    expect(quoteMock).toHaveBeenCalledWith(
      testDeployment.arbitrumSepolia.router,
      INVOICE_ID,
      SELLER,
      250_000n,
      undefined,
      payer.address,
    );
    expect(payMock).toHaveBeenCalledTimes(1);
    expect(payMock).toHaveBeenCalledWith(
      expect.objectContaining({
        invoiceId: INVOICE_ID,
        amount6: 250_000n,
        lzFeeWei: 987_654n,
      }),
    );
  });
});
