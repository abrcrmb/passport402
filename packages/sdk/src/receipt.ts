import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify } from "node:crypto";

export const RECEIPT_SCHEMA_VERSION = "passport402.receipt.v1";
export const RECEIPT_SIGNATURE_ALGORITHM = "Ed25519";

export interface ReceiptSignature {
  algorithm: typeof RECEIPT_SIGNATURE_ALGORITHM;
  keyId: string;
  publicKey: string;
  value: string;
}

export interface SignableReceipt {
  schemaVersion?: string;
  signature?: ReceiptSignature | null;
  [key: string]: unknown;
}

function privateKeyFromSecret(secret: string) {
  const text = secret.trim();
  if (!text) throw new Error("Receipt signing key is empty.");
  if (text.includes("BEGIN PRIVATE KEY")) {
    return createPrivateKey({ key: text.replace(/\\n/g, "\n"), format: "pem", type: "pkcs8" });
  }
  let seed: Buffer;
  try {
    seed = Buffer.from(text, "base64url");
  } catch {
    throw new Error("Receipt signing key must be a base64url 32-byte seed or PKCS8 PEM.");
  }
  if (seed.length !== 32) {
    throw new Error("Receipt signing key must be a base64url 32-byte seed or PKCS8 PEM.");
  }
  // Ed25519 PKCS8 wrapper: fixed prefix followed by the 32-byte seed.
  const prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  return createPrivateKey({ key: Buffer.concat([prefix, seed]), format: "der", type: "pkcs8" });
}

function rawPublicKey(privateKey: ReturnType<typeof createPrivateKey>): Buffer {
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  return spki.subarray(spki.length - 32);
}

function publicKeyId(publicKeyBase64Url: string): string {
  return `ed25519:${createHash("sha256").update(publicKeyBase64Url).digest("hex").slice(0, 16)}`;
}

export function generateReceiptSigningSeed(): string {
  return randomBytes(32).toString("base64url");
}

export function receiptPublicKeyFromSecret(secret: string): { algorithm: typeof RECEIPT_SIGNATURE_ALGORITHM; keyId: string; publicKey: string } {
  const raw = rawPublicKey(privateKeyFromSecret(secret));
  const publicKey = raw.toString("base64url");
  return { algorithm: RECEIPT_SIGNATURE_ALGORITHM, keyId: publicKeyId(publicKey), publicKey };
}

/** Deterministic JSON with sorted object keys; arrays keep their order. */
export function canonicalizeReceipt(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Receipt contains a non-finite number.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalizeReceipt(item === undefined ? null : item)).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalizeReceipt(record[key])}`).join(",")}}`;
  }
  throw new Error("Receipt contains an unsupported value.");
}

export function signReceipt<T extends object>(
  receipt: T,
  secret: string,
): Omit<T, "schemaVersion" | "signature"> & { schemaVersion: string; signature: ReceiptSignature } {
  const privateKey = privateKeyFromSecret(secret);
  const raw = rawPublicKey(privateKey);
  const publicKey = raw.toString("base64url");
  const record = receipt as Record<string, unknown>;
  const schemaVersion = typeof record.schemaVersion === "string" ? record.schemaVersion : RECEIPT_SCHEMA_VERSION;
  const unsigned = { ...record, schemaVersion, signature: null };
  const message = Buffer.from(canonicalizeReceipt(unsigned), "utf8");
  const value = sign(null, message, privateKey).toString("base64url");
  return {
    ...receipt,
    schemaVersion,
    signature: {
      algorithm: RECEIPT_SIGNATURE_ALGORITHM,
      keyId: publicKeyId(publicKey),
      publicKey,
      value,
    },
  } as Omit<T, "schemaVersion" | "signature"> & { schemaVersion: string; signature: ReceiptSignature };
}

export function verifyReceiptSignature(
  input: unknown,
  expected?: { publicKey?: string; keyId?: string },
): { valid: boolean; reason: string | null; keyId: string | null } {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return { valid: false, reason: "Receipt is not a JSON object.", keyId: null };
    }
    const receipt = input as Record<string, unknown>;
    if (receipt.schemaVersion !== RECEIPT_SCHEMA_VERSION) {
      return { valid: false, reason: `Unsupported receipt schemaVersion: ${String(receipt.schemaVersion)}`, keyId: null };
    }
    const rawSignature = receipt.signature;
    if (!rawSignature || typeof rawSignature !== "object" || Array.isArray(rawSignature)) {
      return { valid: false, reason: "Receipt is not signed.", keyId: null };
    }
    const signature = rawSignature as Partial<ReceiptSignature>;
    if (signature.algorithm !== RECEIPT_SIGNATURE_ALGORITHM) {
      return { valid: false, reason: `Unsupported signature algorithm: ${String(signature.algorithm)}`, keyId: null };
    }
    const raw = Buffer.from(String(signature.publicKey ?? ""), "base64url");
    if (raw.length !== 32) return { valid: false, reason: "Signature public key is invalid.", keyId: null };
    const computedKeyId = publicKeyId(String(signature.publicKey));
    if (signature.keyId !== computedKeyId) {
      return { valid: false, reason: "Signature keyId does not match the public key.", keyId: computedKeyId };
    }
    if (expected?.publicKey && signature.publicKey !== expected.publicKey) {
      return { valid: false, reason: "Signature public key does not match the expected key.", keyId: computedKeyId };
    }
    if (expected?.keyId && signature.keyId !== expected.keyId) {
      return { valid: false, reason: "Signature keyId does not match the expected key.", keyId: computedKeyId };
    }
    const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex");
    const publicKey = createPublicKey({ key: Buffer.concat([spkiPrefix, raw]), format: "der", type: "spki" });
    const unsigned = { ...receipt, signature: null };
    const message = Buffer.from(canonicalizeReceipt(unsigned), "utf8");
    const valid = verify(null, message, publicKey, Buffer.from(String(signature.value ?? ""), "base64url"));
    return { valid, reason: valid ? null : "Signature does not match the receipt data.", keyId: computedKeyId };
  } catch (error) {
    return { valid: false, reason: error instanceof Error ? error.message : "Signature verification failed.", keyId: null };
  }
}
