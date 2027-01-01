import { describe, expect, it } from "vitest";
import {
  decodeBrowserHeaderJson,
  encodeBrowserHeaderJson,
  encodeBrowserProof,
  formatUsdc6,
  parseBrowserChallenge,
} from "../lib/browser-payment";

const INVOICE_ID = "0x" + "11".repeat(32);
const TX_HASH = "0x" + "aa".repeat(32);
const ASSET = "0x" + "22".repeat(20);
const ROUTER = "0x" + "33".repeat(20);

function challengeHeader(overrides: Record<string, unknown> = {}) {
  return encodeBrowserHeaderJson({
    x402Version: 2,
    resource: { url: "https://passport402.up.railway.app/api/premium/latest-ledger" },
    accepts: [
      {
        scheme: "passport",
        network: "eip155:421614",
        amount: "250000",
        asset: ASSET,
        payTo: ROUTER,
        maxTimeoutSeconds: 300,
        extra: {
          invoiceId: INVOICE_ID,
          stellarSeller: "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26",
          stellarAmount: "2500000",
        },
        ...overrides,
      },
    ],
  });
}

describe("browser wallet payment helpers", () => {
  it("parses a Passport challenge from a base64 header", () => {
    const challenge = parseBrowserChallenge(challengeHeader());
    expect(challenge.invoiceId).toBe(INVOICE_ID);
    expect(challenge.amount6).toBe(250_000n);
    expect(challenge.asset).toBe(ASSET);
    expect(challenge.payTo).toBe(ROUTER);
    expect(challenge.seller).toContain("GD6VVZJ2");
    expect(challenge.resourceUrl).toContain("/api/premium/latest-ledger");
    expect(formatUsdc6(challenge.amount6)).toBe("0.25");
  });

  it("rejects wrong networks, missing Passport options and bad IDs", () => {
    expect(() => parseBrowserChallenge("not-base64-json")).toThrow();
    expect(() => parseBrowserChallenge(challengeHeader({ network: "eip155:1" }))).toThrow(/network/i);
    expect(() => parseBrowserChallenge(challengeHeader({ extra: { invoiceId: "0xbad", stellarSeller: "G" } }))).toThrow(
      /invoice ID/i,
    );
    expect(() => parseBrowserChallenge(challengeHeader({ scheme: "exact" }))).toThrow(/no Passport/i);
  });

  it("encodes a proof header the server can decode", () => {
    const header = encodeBrowserProof({ invoiceId: INVOICE_ID, txHash: TX_HASH });
    const decoded = decodeBrowserHeaderJson(header) as {
      x402Version: number;
      scheme: string;
      network: string;
      payload: { invoiceId: string; txHash: string };
    };
    expect(decoded).toEqual({
      x402Version: 2,
      scheme: "passport",
      network: "eip155:421614",
      payload: { invoiceId: INVOICE_ID, txHash: TX_HASH },
    });
    expect(() => encodeBrowserProof({ invoiceId: INVOICE_ID, txHash: "0xbad" })).toThrow(/Transaction hash/i);
  });
});
