import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runCli } from "../bin/passport-fetch.ts";
import { PAYMENT_REQUIRED_HEADER, PAYMENT_SIGNATURE_HEADER } from "../challenge.ts";
import { passportFetch } from "../client.ts";
import { ROUTER, SELLER, challengeFor, jsonResponse, testDeployment } from "./helpers.ts";

const URL_UNDER_TEST = "http://localhost/api/premium/asset-report";
const INVOICE_ID = "0x00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const PAY_TX = "0x" + "ab".repeat(32);
const OTHER_SELLER = `C${SELLER.slice(1)}`;
const OTHER_ROUTER = "0x" + "12".repeat(20);

function paymentFetch() {
  const challenge = challengeFor(INVOICE_ID, URL_UNDER_TEST);
  return vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (!headers.get(PAYMENT_SIGNATURE_HEADER)) {
      return jsonResponse(
        { invoiceId: INVOICE_ID },
        402,
        { [PAYMENT_REQUIRED_HEADER]: challenge.header },
      );
    }
    return jsonResponse({ ok: true, invoiceId: INVOICE_ID }, 200);
  }) as unknown as typeof fetch;
}

function payMock() {
  return vi.fn(async () => ({ txHash: PAY_TX }));
}

async function makeTempSpendFile(): Promise<{ dir: string; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), "passport-spend-"));
  return { dir, file: join(dir, "spend.json") };
}

describe("passportFetch buyer spend limits", () => {
  it("rejects a price above the maximum before paying", async () => {
    const pay = payMock();
    await expect(
      passportFetch(URL_UNDER_TEST, {
        fetchImpl: paymentFetch(),
        pay,
        deployment: testDeployment,
        spendLimits: { maxPrice6: 100_000n },
      }),
    ).rejects.toMatchObject({
      name: "PassportSpendLimitError",
      reason: "max_price",
      message: "Price 0.25 USDC is above the maximum price 0.1 USDC.",
    });
    expect(pay).not.toHaveBeenCalled();
  });

  it("rejects an unlisted seller before paying", async () => {
    const pay = payMock();
    await expect(
      passportFetch(URL_UNDER_TEST, {
        fetchImpl: paymentFetch(),
        pay,
        deployment: testDeployment,
        spendLimits: { allowedSeller: OTHER_SELLER },
      }),
    ).rejects.toMatchObject({
      name: "PassportSpendLimitError",
      reason: "seller",
      message: expect.stringContaining("is not the allowed seller"),
    });
    expect(pay).not.toHaveBeenCalled();
  });

  it("rejects an unlisted router before paying", async () => {
    const pay = payMock();
    await expect(
      passportFetch(URL_UNDER_TEST, {
        fetchImpl: paymentFetch(),
        pay,
        deployment: testDeployment,
        spendLimits: { allowedRouter: OTHER_ROUTER },
      }),
    ).rejects.toMatchObject({
      name: "PassportSpendLimitError",
      reason: "router",
      message: expect.stringContaining("is not the allowed router"),
    });
    expect(pay).not.toHaveBeenCalled();
  });

  it("allows a payment that matches every static limit", async () => {
    const pay = payMock();
    const result = await passportFetch(URL_UNDER_TEST, {
      fetchImpl: paymentFetch(),
      pay,
      deployment: testDeployment,
      spendLimits: {
        maxPrice6: 250_000n,
        allowedSeller: SELLER,
        allowedRouter: "0x" + ROUTER.slice(2).toUpperCase(),
      },
    });
    expect(result.status).toBe(200);
    expect(pay).toHaveBeenCalledTimes(1);
  });

  it("enforces the daily budget and resets it at 00:00 UTC", async () => {
    const { dir, file } = await makeTempSpendFile();
    try {
      const fetchImpl = paymentFetch();
      const pay = payMock();
      const dayOne = new Date("2026-12-26T12:00:00Z");
      const dayTwo = new Date("2026-12-27T00:00:01Z");
      const options = {
        fetchImpl,
        pay,
        deployment: testDeployment,
        spendLimits: { dailyBudget6: 250_000n, spendFile: file, now: () => dayOne },
      };

      const first = await passportFetch(URL_UNDER_TEST, options);
      expect(first.status).toBe(200);
      expect(pay).toHaveBeenCalledTimes(1);
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
        version: 1,
        day: "2026-12-26",
        spent6: "250000",
      });

      await expect(passportFetch(URL_UNDER_TEST, options)).rejects.toMatchObject({
        name: "PassportSpendLimitError",
        reason: "daily_budget",
        message: expect.stringContaining("Daily budget 0.25 USDC would be exceeded"),
      });
      expect(pay).toHaveBeenCalledTimes(1);

      const nextDay = await passportFetch(URL_UNDER_TEST, {
        ...options,
        spendLimits: { dailyBudget6: 250_000n, spendFile: file, now: () => dayTwo },
      });
      expect(nextDay.status).toBe(200);
      expect(pay).toHaveBeenCalledTimes(2);
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
        version: 1,
        day: "2026-12-27",
        spent6: "250000",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("releases a daily-budget reservation when the payment call fails", async () => {
    const { dir, file } = await makeTempSpendFile();
    try {
      const pay = payMock();
      pay.mockRejectedValueOnce(new Error("pay reverted"));
      const options = {
        fetchImpl: paymentFetch(),
        pay,
        deployment: testDeployment,
        spendLimits: { dailyBudget6: 250_000n, spendFile: file },
      };

      await expect(passportFetch(URL_UNDER_TEST, options)).rejects.toThrow("pay reverted");
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
        version: 1,
        day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        spent6: "0",
      });

      const retry = await passportFetch(URL_UNDER_TEST, options);
      expect(retry.status).toBe(200);
      expect(pay).toHaveBeenCalledTimes(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses to pay when the daily spend state file is corrupt", async () => {
    const { dir, file } = await makeTempSpendFile();
    try {
      await writeFile(file, "{broken", "utf8");
      const pay = payMock();
      await expect(
        passportFetch(URL_UNDER_TEST, {
          fetchImpl: paymentFetch(),
          pay,
          deployment: testDeployment,
          spendLimits: { dailyBudget6: 250_000n, spendFile: file },
        }),
      ).rejects.toMatchObject({
        name: "PassportSpendLimitError",
        reason: "state",
        message: expect.stringContaining("not valid JSON"),
      });
      expect(pay).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("passport-fetch CLI spend limits", () => {
  it("rejects a price above --max-price before paying", async () => {
    const pay = payMock();
    const errors: string[] = [];
    const code = await runCli([URL_UNDER_TEST, "--max-price", "0.10"], {
      fetchImpl: paymentFetch(),
      pay,
      deployment: testDeployment,
      env: {},
      stdout: () => {},
      stderr: (line) => errors.push(line),
    });
    expect(code).toBe(1);
    expect(errors.join("\n")).toContain("above the maximum price 0.1 USDC");
    expect(pay).not.toHaveBeenCalled();
  });

  it("enforces --seller, --router, --max-price and --daily-budget across CLI runs", async () => {
    const { dir, file } = await makeTempSpendFile();
    try {
      const pay = payMock();
      const args = [
        URL_UNDER_TEST,
        "--seller",
        SELLER,
        "--router",
        ROUTER,
        "--max-price",
        "0.25",
        "--daily-budget",
        "0.25",
        "--spend-file",
        file,
        "--timeout",
        "5",
      ];
      const firstOut: string[] = [];
      const first = await runCli(args, {
        fetchImpl: paymentFetch(),
        pay,
        deployment: testDeployment,
        env: {},
        stdout: (line) => firstOut.push(line),
        stderr: () => {},
      });
      expect(first).toBe(0);
      expect(firstOut.join("\n")).toContain("Payment settled");
      expect(pay).toHaveBeenCalledTimes(1);

      const errors: string[] = [];
      const second = await runCli(args, {
        fetchImpl: paymentFetch(),
        pay,
        deployment: testDeployment,
        env: {},
        stdout: () => {},
        stderr: (line) => errors.push(line),
      });
      expect(second).toBe(1);
      expect(errors.join("\n")).toContain("Daily budget 0.25 USDC would be exceeded");
      expect(pay).toHaveBeenCalledTimes(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects invalid spend-limit flag values before fetching", async () => {
    const cases: [string[], RegExp][] = [
      [["--max-price", "-1"], /Invalid USDC price/],
      [["--daily-budget", "0.1234567"], /Invalid USDC price/],
      [["--seller", "not-a-stellar-address"], /needs a Stellar/],
      [["--router", "0x1234"], /needs a 0x-prefixed 20-byte EVM address/],
      [["--spend-file", ""], /needs a file path/],
    ];
    for (const [args, pattern] of cases) {
      const fetchImpl = vi.fn();
      const errors: string[] = [];
      const code = await runCli([URL_UNDER_TEST, ...args], {
        fetchImpl: fetchImpl as unknown as typeof fetch,
        env: {},
        stdout: () => {},
        stderr: (line) => errors.push(line),
      });
      expect(code).toBe(1);
      expect(errors.join("\n")).toMatch(pattern);
      expect(fetchImpl).not.toHaveBeenCalled();
    }
  });

  it("documents the spend-limit flags in --help", async () => {
    const out: string[] = [];
    const code = await runCli(["--help"], { stdout: (line) => out.push(line) });
    expect(code).toBe(0);
    const help = out.join("\n");
    for (const flag of ["--max-price", "--seller", "--router", "--daily-budget", "--spend-file"]) {
      expect(help).toContain(flag);
    }
  });
});
