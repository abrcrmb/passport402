import { describe, expect, it } from "vitest";
import {
  canonicalizeReceipt,
  generateReceiptSigningSeed,
  receiptPublicKeyFromSecret,
  RECEIPT_SCHEMA_VERSION,
  signReceipt,
  verifyReceiptSignature,
} from "../receipt.js";

function sampleReceipt() {
  return {
    schemaVersion: RECEIPT_SCHEMA_VERSION,
    invoiceId: "0x" + "11".repeat(32),
    path: "passport",
    status: "served",
    amount6: "250000",
    seller: "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26",
    resource: "/api/premium/latest-ledger",
    baseTx: "0x" + "aa".repeat(32),
    lzGuid: "0x" + "bb".repeat(32),
    stellarTx: "cc".repeat(32),
    payload: { ledger: 123, items: ["a", "b"], nested: { z: 1, a: 2 } },
    signature: null,
  };
}

describe("signed portable receipts", () => {
  it("signs a receipt and verifies it offline", () => {
    const secret = generateReceiptSigningSeed();
    const signed = signReceipt(sampleReceipt(), secret);
    expect(signed.signature.algorithm).toBe("Ed25519");
    expect(signed.signature.keyId).toMatch(/^ed25519:[0-9a-f]{16}$/);
    expect(signed.signature.publicKey).toBeTruthy();
    expect(verifyReceiptSignature(signed)).toEqual({ valid: true, reason: null, keyId: signed.signature.keyId });
    const published = receiptPublicKeyFromSecret(secret);
    expect(published.publicKey).toBe(signed.signature.publicKey);
    expect(verifyReceiptSignature(signed, { publicKey: published.publicKey, keyId: published.keyId }).valid).toBe(true);
  });

  it("rejects tampered data, wrong schema and a different key", () => {
    const secret = generateReceiptSigningSeed();
    const signed = signReceipt(sampleReceipt(), secret);
    expect(verifyReceiptSignature({ ...signed, payload: { ledger: 124 } }).valid).toBe(false);
    expect(verifyReceiptSignature({ ...signed, schemaVersion: "v0" }).valid).toBe(false);
    expect(verifyReceiptSignature({ ...signed, signature: null }).valid).toBe(false);
    const other = receiptPublicKeyFromSecret(generateReceiptSigningSeed());
    expect(verifyReceiptSignature(signed, { publicKey: other.publicKey }).valid).toBe(false);
  });

  it("canonicalizes keys deterministically regardless of insertion order", () => {
    expect(canonicalizeReceipt({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalizeReceipt({ a: { c: 3, d: 2 }, b: 1 }));
    expect(canonicalizeReceipt({ arr: [{ b: 1, a: 2 }, "x"] })).toBe('{"arr":[{"a":2,"b":1},"x"]}');
  });
});
