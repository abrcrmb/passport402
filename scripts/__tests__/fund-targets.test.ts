import { describe, expect, it } from "vitest";
import { parseFundArgs, parseTargetAmount, routerFloatExitCode } from "../fund.ts";

describe("fund target options", () => {
  it("uses the default float and vault targets", () => {
    expect(parseFundArgs([])).toEqual({
      help: false,
      floatTargetWei: 10_000_000_000_000_000n,
      vaultTarget7: 100_000_000n,
    });
  });

  it("accepts float and vault targets above the minimums", () => {
    expect(parseFundArgs(["--float", "0.02", "--vault", "25"])).toEqual({
      help: false,
      floatTargetWei: 20_000_000_000_000_000n,
      vaultTarget7: 250_000_000n,
    });
  });

  it("accepts aliases, equals syntax and decimal targets", () => {
    expect(parseFundArgs(["--float-target=0.0055", "--vault-target", "12.5"])).toEqual({
      help: false,
      floatTargetWei: 5_500_000_000_000_000n,
      vaultTarget7: 125_000_000n,
    });
    expect(parseTargetAmount("12.5", 7, "--vault")).toBe(125_000_000n);
  });

  it("accepts targets exactly at the minimums", () => {
    expect(parseFundArgs(["--float", "0.005", "--vault", "5"])).toEqual({
      help: false,
      floatTargetWei: 5_000_000_000_000_000n,
      vaultTarget7: 50_000_000n,
    });
  });

  it("rejects targets below the minimums", () => {
    expect(() => parseFundArgs(["--float", "0.0049"])).toThrow(/below the 0.005 ETH minimum/);
    expect(() => parseFundArgs(["--vault", "4.9"])).toThrow(/below the 5 USDC minimum/);
  });

  it("rejects missing, invalid and unknown options", () => {
    const cases: [string[], RegExp][] = [
      [["--float"], /needs an ETH amount/],
      [["--vault"], /needs a USDC amount/],
      [["--float", "abc"], /must be a positive decimal number/],
      [["--float", "-0.02"], /must be a positive decimal number/],
      [["--float", "0.0000000000000000001"], /at most 18 decimal places/],
      [["--vault", "10.12345678"], /at most 7 decimal places/],
      [["--vault", "10", "--bogus"], /Unknown option: --bogus/],
      [["extra"], /Unexpected argument: extra/],
    ];
    for (const [argv, pattern] of cases) {
      expect(() => parseFundArgs(argv)).toThrow(pattern);
    }
  });

  it("returns help for -h and --help", () => {
    expect(parseFundArgs(["--help"]).help).toBe(true);
    expect(parseFundArgs(["-h"]).help).toBe(true);
  });

  it("exits non-zero when the router float ends below the requested target", () => {
    expect(routerFloatExitCode(9_000_000_000_000_000n, 10_000_000_000_000_000n)).toBe(1);
  });

  it("exits non-zero when the router float ends below the 0.005 ETH minimum", () => {
    expect(routerFloatExitCode(4_000_000_000_000_000n, 5_000_000_000_000_000n)).toBe(1);
  });

  it("exits zero when the router float reaches or passes the target", () => {
    expect(routerFloatExitCode(10_000_000_000_000_000n, 10_000_000_000_000_000n)).toBe(0);
    expect(routerFloatExitCode(12_000_000_000_000_000n, 10_000_000_000_000_000n)).toBe(0);
  });
});
