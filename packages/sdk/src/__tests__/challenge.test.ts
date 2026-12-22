import { describe, expect, it } from "vitest";
import {
  ARBITRUM_SEPOLIA_NETWORK,
  PAYMENT_REQUIRED_HEADER,
  PAYMENT_SIGNATURE_HEADER,
  createPaymentRequired,
  createProof,
  decodeHeaderJson,
  decodePaymentRequired,
  decodeProof,
  encodePaymentRequired,
  encodeProof,
  parseUsdc6,
} from "../challenge.ts";
import { INVOICE_ID, ROUTER, SELLER, SETTLEMENT, USDC, USDC_SAC } from "./helpers.ts";

const challenge = createPaymentRequired({
  invoiceId: INVOICE_ID,
  amount6: "250000",
  amount7: "2500000",
  asset: USDC,
  payTo: ROUTER,
  stellarSeller: SELLER,
  stellarSettlement: SETTLEMENT,
  stellarAsset: USDC_SAC,
  resourceUrl: "http://localhost/api/premium/asset-report",
  description: "Stellar asset report",
  mimeType: "application/json",
});

describe("challenge headers", () => {
  it("encodes the x402 v2 PAYMENT-REQUIRED shape", () => {
    const header = encodePaymentRequired(challenge);
    expect(PAYMENT_REQUIRED_HEADER).toBe("PAYMENT-REQUIRED");
    expect(PAYMENT_SIGNATURE_HEADER).toBe("PAYMENT-SIGNATURE");

    const raw = decodeHeaderJson(header) as {
      x402Version: number;
      resource: { url: string; description: string; mimeType: string };
      accepts: {
        scheme: string;
        network: string;
        amount: string;
        asset: string;
        payTo: string;
        maxTimeoutSeconds: number;
        extra: {
          invoiceId: string;
          stellarSeller: string;
          stellarSettlement: string;
          stellarAsset: string;
          stellarAmount: string;
        };
      }[];
    };
    expect(raw.x402Version).toBe(2);
    expect(raw.resource.url).toBe("http://localhost/api/premium/asset-report");
    expect(raw.accepts).toHaveLength(1);
    const accept = raw.accepts[0];
    expect(accept?.scheme).toBe("passport");
    expect(accept?.network).toBe(ARBITRUM_SEPOLIA_NETWORK);
    expect(accept?.amount).toBe("250000");
    expect(accept?.asset).toBe(USDC);
    expect(accept?.payTo).toBe(ROUTER);
    expect(accept?.maxTimeoutSeconds).toBe(300);
    expect(accept?.extra).toMatchObject({
      invoiceId: INVOICE_ID,
      stellarSeller: SELLER,
      stellarSettlement: SETTLEMENT,
      stellarAsset: USDC_SAC,
      stellarAmount: "2500000",
      name: "USDC",
      version: "2",
    });
  });

  it("decodes a PAYMENT-REQUIRED header", () => {
    const decoded = decodePaymentRequired(encodePaymentRequired(challenge));
    expect(decoded).toEqual(challenge);
  });

  it("rejects malformed PAYMENT-REQUIRED headers", () => {
    expect(() => decodePaymentRequired("not base64 json")).toThrow();
    const bad = Buffer.from(JSON.stringify({ x402Version: 1 }), "utf8").toString("base64");
    expect(() => decodePaymentRequired(bad)).toThrow(/PAYMENT-REQUIRED/);
    const wrongScheme = Buffer.from(
      JSON.stringify({
        ...challenge,
        accepts: [{ ...challenge.accepts[0], scheme: "exact" }],
      }),
      "utf8",
    ).toString("base64");
    expect(() => decodePaymentRequired(wrongScheme)).toThrow();
  });

  it("round-trips a PAYMENT-SIGNATURE proof", () => {
    const proof = createProof({ invoiceId: INVOICE_ID, txHash: "0x" + "ab".repeat(32) });
    expect(proof.x402Version).toBe(2);
    expect(proof.scheme).toBe("passport");
    expect(proof.network).toBe("eip155:421614");
    const decoded = decodeProof(encodeProof(proof));
    expect(decoded).toEqual(proof);
    expect(() => decodeProof("bad")).toThrow();
    expect(() => decodeProof(encodeProof(createProof({ invoiceId: "0x1234" as `0x${string}` })))).toThrow();
  });

  it("parses USDC decimal prices without floats", () => {
    expect(parseUsdc6("0.25")).toBe(250_000n);
    expect(parseUsdc6("1")).toBe(1_000_000n);
    expect(parseUsdc6("10.000001")).toBe(10_000_001n);
    expect(() => parseUsdc6("0.1234567")).toThrow();
    expect(() => parseUsdc6("-1")).toThrow();
    expect(() => parseUsdc6("abc")).toThrow();
  });
});
