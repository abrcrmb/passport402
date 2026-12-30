import { beforeEach, describe, expect, it, vi } from "vitest";

const payMock = vi.hoisted(() =>
  vi.fn(async () => ({ txHash: "0x" + "ab".repeat(32), approved: false, account: "0x" + "11".repeat(20) })),
);

vi.mock("../evm.ts", () => ({
  payForInvoice: payMock,
}));

import { PAYMENT_REQUIRED_HEADER, PAYMENT_SIGNATURE_HEADER } from "../challenge.ts";
import { passportFetch } from "../client.ts";
import { challengeFor, jsonResponse, testDeployment } from "./helpers.ts";

const URL_UNDER_TEST = "http://localhost/api/premium/asset-report";
const INVOICE_ID = "0x00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

describe("passportFetch lzFeeWei pass-through", () => {
  beforeEach(() => {
    payMock.mockClear();
  });

  it("passes lzFeeWei to payForInvoice when built-in payment is used", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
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

    const result = await passportFetch(URL_UNDER_TEST, {
      fetchImpl,
      privateKey: ("0x" + "11".repeat(32)) as `0x${string}`,
      deployment: testDeployment,
      lzFeeWei: 12_345n,
      pollIntervalMs: 1,
      timeoutSeconds: 5,
    });

    expect(result.status).toBe(200);
    expect(payMock).toHaveBeenCalledTimes(1);
    expect(payMock).toHaveBeenCalledWith(
      expect.objectContaining({
        invoiceId: INVOICE_ID,
        amount6: 250_000n,
        lzFeeWei: 12_345n,
      }),
    );
  });
});
