import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { amount6To7, decodeMessage, encodeMessage, encodeMessageHex, isValidSellerStrKey } from "../codec.js";
import { SELLER, USDC_SAC } from "./helpers.js";

interface Golden {
  version: number;
  invoiceId: string;
  stellarSeller: string;
  amount6: number;
  payer: string;
  messageHex: string;
}

const golden = JSON.parse(
  readFileSync(new URL("../codec.golden.json", import.meta.url), "utf8"),
) as Golden;

describe("codec", () => {
  it("encodes the golden vector", () => {
    const message = encodeMessageHex({
      invoiceId: golden.invoiceId,
      seller: golden.stellarSeller,
      amount6: golden.amount6,
      payer: golden.payer,
    });
    expect(message.toLowerCase()).toBe(golden.messageHex.toLowerCase());
    expect(Buffer.from(message.slice(2), "hex").length).toBe(62 + golden.stellarSeller.length);
  });

  it("decodes the golden vector", () => {
    const decoded = decodeMessage(golden.messageHex);
    expect(decoded).toEqual({
      version: 1,
      invoiceId: golden.invoiceId,
      seller: golden.stellarSeller,
      amount6: 250000n,
      payer: golden.payer,
    });
  });

  it("round-trips a contract seller (C...)", () => {
    const bytes = encodeMessage({
      invoiceId: golden.invoiceId,
      seller: USDC_SAC,
      amount6: 250000n,
      payer: golden.payer,
    });
    const decoded = decodeMessage(bytes);
    expect(decoded.seller).toBe(USDC_SAC);
    expect(decoded.amount6).toBe(250000n);
    expect(isValidSellerStrKey(SELLER)).toBe(true);
  });

  it("rejects bad inputs", () => {
    expect(() => encodeMessage({ invoiceId: "0x1234", seller: SELLER, amount6: 1n, payer: golden.payer })).toThrow();
    expect(() => encodeMessage({ invoiceId: golden.invoiceId, seller: "not-a-strkey", amount6: 1n, payer: golden.payer })).toThrow();
    expect(() => encodeMessage({ invoiceId: golden.invoiceId, seller: SELLER, amount6: -1n, payer: golden.payer })).toThrow();
    expect(() => encodeMessage({ invoiceId: golden.invoiceId, seller: SELLER, amount6: 1n << 64n, payer: golden.payer })).toThrow();
    expect(isValidSellerStrKey("GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN8")).toBe(false);
  });

  it("rejects bad messages on decode", () => {
    const bytes = Buffer.from(golden.messageHex.slice(2), "hex");
    const wrongVersion = Buffer.from(bytes);
    wrongVersion[0] = 2;
    expect(() => decodeMessage(wrongVersion)).toThrow(/version/i);

    const short = bytes.subarray(0, bytes.length - 1);
    expect(() => decodeMessage(short)).toThrow(/length/i);

    const badSellerLen = Buffer.from(bytes);
    badSellerLen[33] = 0;
    expect(() => decodeMessage(badSellerLen)).toThrow();

    const badSeller = Buffer.from(bytes);
    badSeller[34] = "x".charCodeAt(0);
    expect(() => decodeMessage(badSeller)).toThrow(/StrKey/i);
  });

  it("converts 6-decimal amounts to 7 decimals", () => {
    expect(amount6To7(250000n)).toBe(2_500_000n);
    expect(amount6To7(1_000_000n)).toBe(10_000_000n);
  });
});
