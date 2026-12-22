import { describe, expect, it, vi } from "vitest";
import { runCli } from "../bin/passport-fetch.ts";
import { PAYMENT_REQUIRED_HEADER, PAYMENT_SIGNATURE_HEADER, createProof, decodeHeaderJson, decodeProof } from "../challenge.ts";
import { PassportTimeoutError, passportFetch } from "../client.ts";
import { ROUTER, USDC, challengeFor, jsonResponse, testDeployment } from "./helpers.ts";

const URL_UNDER_TEST = "http://localhost/api/premium/asset-report";
const INVOICE_ID = "0x00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const PAY_TX = "0x" + "ab".repeat(32);
const STELLAR_TX = "cd".repeat(32);

function mockFetchSequence() {
  let proofCalls = 0;
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/api/passport/receipt/")) {
      return jsonResponse({
        invoiceId: INVOICE_ID,
        status: "served",
        baseTx: PAY_TX,
        lzGuid: "0x" + "99".repeat(32),
        stellarTx: STELLAR_TX,
      });
    }
    const headers = new Headers(init?.headers);
    if (!headers.get(PAYMENT_SIGNATURE_HEADER)) {
      const challenge = challengeFor(INVOICE_ID, URL_UNDER_TEST);
      return jsonResponse(
        { error: "PAYMENT-SIGNATURE header is required", invoiceId: INVOICE_ID, receipt: `/api/passport/receipt/${INVOICE_ID}` },
        402,
        { [PAYMENT_REQUIRED_HEADER]: challenge.header },
      );
    }
    proofCalls++;
    if (proofCalls < 3) {
      return jsonResponse(
        { status: "pending", invoiceId: INVOICE_ID },
        202,
        { Location: `/api/passport/receipt/${INVOICE_ID}`, "Retry-After": "0" },
      );
    }
    return jsonResponse({ asset: "USDC", data: { trustlines: 3 } }, 200);
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, raw: fetchImpl, proofCalls: () => proofCalls };
}

describe("passportFetch", () => {
  it("handles 402 -> pay -> 202 -> 200 and fills links", async () => {
    const { fetchImpl, raw } = mockFetchSequence();
    const progress: string[] = [];
    const pay = vi.fn(async () => ({ txHash: PAY_TX }));
    const result = await passportFetch(URL_UNDER_TEST, {
      fetchImpl,
      pay,
      deployment: testDeployment,
      pollIntervalMs: 1,
      timeoutSeconds: 5,
      onProgress: (event) => progress.push(event),
    });

    expect(result.status).toBe(200);
    expect(result.ok).toBe(true);
    expect(result.body).toEqual({ asset: "USDC", data: { trustlines: 3 } });
    expect(pay).toHaveBeenCalledTimes(1);
    expect(pay).toHaveBeenCalledWith({
      invoiceId: INVOICE_ID,
      seller: testDeployment.stellar.seller,
      amount6: 250_000n,
      router: ROUTER,
      usdc: USDC,
    });
    expect(result.baseTx).toBe(PAY_TX);
    expect(result.stellarTx).toBe(STELLAR_TX);
    expect(result.lzGuid).toBe("0x" + "99".repeat(32));
    expect(result.links).toEqual({
      base: `https://sepolia.arbiscan.io/tx/${PAY_TX}`,
      lzScan: `https://testnet.layerzeroscan.com/tx/${PAY_TX}`,
      stellar: `https://stellar.expert/explorer/testnet/tx/${STELLAR_TX}`,
      receipt: `http://localhost/api/passport/receipt/${INVOICE_ID}`,
    });
    expect(progress).toEqual(["challenged", "paid", "pending", "pending", "served"]);

    // The proof header carries the invoice and Arbitrum tx hash.
    const proofCall = raw.mock.calls.find((call) => {
      const headers = new Headers((call[1] as RequestInit | undefined)?.headers);
      return headers.get(PAYMENT_SIGNATURE_HEADER) !== null;
    });
    expect(proofCall).toBeTruthy();
    const headerValue = new Headers((proofCall?.[1] as RequestInit | undefined)?.headers).get(
      PAYMENT_SIGNATURE_HEADER,
    ) as string;
    const decoded = decodeProof(headerValue);
    expect(decoded).toEqual(createProof({ invoiceId: INVOICE_ID, txHash: PAY_TX }));
    const rawProof = decodeHeaderJson(headerValue) as { payload: { invoiceId: string } };
    expect(rawProof.payload.invoiceId).toBe(INVOICE_ID);
  });

  it("returns a free 200 without paying", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ free: true })) as unknown as typeof fetch;
    const pay = vi.fn(async () => ({ txHash: PAY_TX }));
    const result = await passportFetch(URL_UNDER_TEST, {
      fetchImpl,
      pay,
      deployment: testDeployment,
    });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ free: true });
    expect(pay).not.toHaveBeenCalled();
  });

  it("throws PassportTimeoutError with the receipt URL", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (!headers.get(PAYMENT_SIGNATURE_HEADER)) {
        const challenge = challengeFor(INVOICE_ID, URL_UNDER_TEST);
        return jsonResponse(
          { invoiceId: INVOICE_ID, receipt: `/api/passport/receipt/${INVOICE_ID}` },
          402,
          { [PAYMENT_REQUIRED_HEADER]: challenge.header },
        );
      }
      return jsonResponse({ status: "pending" }, 202, {
        Location: `/api/passport/receipt/${INVOICE_ID}`,
        "Retry-After": "0",
      });
    }) as unknown as typeof fetch;

    await expect(
      passportFetch(URL_UNDER_TEST, {
        fetchImpl,
        pay: async () => ({ txHash: PAY_TX }),
        deployment: testDeployment,
        pollIntervalMs: 1,
        timeoutSeconds: 0.05,
      }),
    ).rejects.toMatchObject({
      name: "PassportTimeoutError",
      receiptUrl: `http://localhost/api/passport/receipt/${INVOICE_ID}`,
      invoiceId: INVOICE_ID,
      baseTx: PAY_TX,
    });
    await expect(
      passportFetch(URL_UNDER_TEST, {
        fetchImpl,
        pay: async () => ({ txHash: PAY_TX }),
        deployment: testDeployment,
        pollIntervalMs: 1,
        timeoutSeconds: 0.05,
      }),
    ).rejects.toBeInstanceOf(PassportTimeoutError);
  });

  it("returns non-200 responses without paying twice", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (!headers.get(PAYMENT_SIGNATURE_HEADER)) {
        const challenge = challengeFor(INVOICE_ID, URL_UNDER_TEST);
        return jsonResponse(
          { invoiceId: INVOICE_ID, receipt: `/api/passport/receipt/${INVOICE_ID}` },
          402,
          { [PAYMENT_REQUIRED_HEADER]: challenge.header },
        );
      }
      return jsonResponse({ error: "Payment does not match this invoice" }, 403);
    }) as unknown as typeof fetch;

    const result = await passportFetch(URL_UNDER_TEST, {
      fetchImpl,
      pay: async () => ({ txHash: PAY_TX }),
      deployment: testDeployment,
    });
    expect(result.status).toBe(403);
    expect(result.ok).toBe(false);
  });

  it("rejects a challenge that pays a different router", async () => {
    const challenge = challengeFor(INVOICE_ID, URL_UNDER_TEST);
    const wrong = {
      ...challenge.json,
      accepts: [{ ...challenge.json.accepts[0], payTo: "0x" + "12".repeat(20) }],
    };
    const header = Buffer.from(JSON.stringify(wrong), "utf8").toString("base64");
    const fetchImpl = vi.fn(async () =>
      jsonResponse({}, 402, { [PAYMENT_REQUIRED_HEADER]: header }),
    ) as unknown as typeof fetch;
    await expect(
      passportFetch(URL_UNDER_TEST, {
        fetchImpl,
        pay: async () => ({ txHash: PAY_TX }),
        deployment: testDeployment,
      }),
    ).rejects.toThrow(/PassportRouter/);
  });
});

describe("passport-fetch CLI", () => {
  it("prints JSON output with --json", async () => {
    const { fetchImpl } = mockFetchSequence();
    const lines: string[] = [];
    const code = await runCli([URL_UNDER_TEST, "--json", "--timeout", "5"], {
      fetchImpl,
      pay: async () => ({ txHash: PAY_TX }),
      deployment: testDeployment,
      stdout: (line) => lines.push(line),
      stderr: (line) => lines.push(`ERR:${line}`),
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(lines.join("\n")) as {
      status: number;
      baseTx: string;
      stellarTx: string;
      links: { base: string; stellar: string };
      body: { asset: string };
    };
    expect(parsed.status).toBe(200);
    expect(parsed.baseTx).toBe(PAY_TX);
    expect(parsed.stellarTx).toBe(STELLAR_TX);
    expect(parsed.links.base).toContain(PAY_TX);
    expect(parsed.body.asset).toBe("USDC");
  });

  it("exits 1 with the receipt URL on timeout", async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (!headers.get(PAYMENT_SIGNATURE_HEADER)) {
        const challenge = challengeFor(INVOICE_ID, URL_UNDER_TEST);
        return jsonResponse(
          { invoiceId: INVOICE_ID, receipt: `/api/passport/receipt/${INVOICE_ID}` },
          402,
          { [PAYMENT_REQUIRED_HEADER]: challenge.header },
        );
      }
      return jsonResponse({ status: "pending" }, 202, {
        Location: `/api/passport/receipt/${INVOICE_ID}`,
        "Retry-After": "0",
      });
    }) as unknown as typeof fetch;
    const out: string[] = [];
    const err: string[] = [];
    const code = await runCli([URL_UNDER_TEST, "--key", "0x" + "11".repeat(32), "--timeout", "0.05"], {
      fetchImpl,
      pay: async () => ({ txHash: PAY_TX }),
      deployment: testDeployment,
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    });
    expect(code).toBe(1);
    expect(err.join("\n")).toContain(`/api/passport/receipt/${INVOICE_ID}`);
  });

  it("shows help with --help", async () => {
    const out: string[] = [];
    const code = await runCli(["--help"], { stdout: (line) => out.push(line) });
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("passport-fetch");
  });
});
