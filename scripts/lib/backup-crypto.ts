import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const BACKUP_ENCRYPTION_SCHEMA_VERSION = 1;
export const BACKUP_ENCRYPTION_ALGORITHM = "aes-256-gcm";
const AAD = Buffer.from("passport402.backup.v1", "utf8");

interface EncryptedBackupEnvelope {
  schemaVersion: 1;
  algorithm: "aes-256-gcm";
  iv: string;
  tag: string;
  data: string;
}

export function backupKeyFromSecret(secret: string): Buffer {
  const text = secret.trim();
  if (!text) throw new Error("BACKUP_ENCRYPTION_KEY is empty.");
  if (!/^[A-Za-z0-9_-]{43}$/.test(text)) {
    throw new Error("BACKUP_ENCRYPTION_KEY must be a base64url 32-byte key.");
  }
  const key = Buffer.from(text, "base64url");
  if (key.length !== 32) throw new Error("BACKUP_ENCRYPTION_KEY must be a base64url 32-byte key.");
  return key;
}

export function encryptBackupBytes(plaintext: Buffer, secret: string): Buffer {
  const key = backupKeyFromSecret(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv(BACKUP_ENCRYPTION_ALGORITHM, key, iv);
  cipher.setAAD(AAD);
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const envelope: EncryptedBackupEnvelope = {
    schemaVersion: BACKUP_ENCRYPTION_SCHEMA_VERSION,
    algorithm: BACKUP_ENCRYPTION_ALGORITHM,
    iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
    data: data.toString("base64url"),
  };
  return Buffer.from(`${JSON.stringify(envelope)}\n`, "utf8");
}

export function isEncryptedBackupBytes(data: Buffer): boolean {
  try {
    const parsed = JSON.parse(data.toString("utf8")) as Partial<EncryptedBackupEnvelope>;
    return (
      parsed.schemaVersion === BACKUP_ENCRYPTION_SCHEMA_VERSION &&
      parsed.algorithm === BACKUP_ENCRYPTION_ALGORITHM &&
      typeof parsed.iv === "string" &&
      typeof parsed.tag === "string" &&
      typeof parsed.data === "string"
    );
  } catch {
    return false;
  }
}

export function decryptBackupBytes(envelopeBytes: Buffer, secret: string): Buffer {
  const key = backupKeyFromSecret(secret);
  let envelope: Partial<EncryptedBackupEnvelope>;
  try {
    envelope = JSON.parse(envelopeBytes.toString("utf8")) as Partial<EncryptedBackupEnvelope>;
  } catch {
    throw new Error("Backup decryption failed: file is not a valid encrypted envelope.");
  }
  if (
    envelope.schemaVersion !== BACKUP_ENCRYPTION_SCHEMA_VERSION ||
    envelope.algorithm !== BACKUP_ENCRYPTION_ALGORITHM ||
    typeof envelope.iv !== "string" ||
    typeof envelope.tag !== "string" ||
    typeof envelope.data !== "string"
  ) {
    throw new Error("Backup decryption failed: unsupported encrypted envelope.");
  }
  const iv = Buffer.from(envelope.iv, "base64url");
  const tag = Buffer.from(envelope.tag, "base64url");
  const data = Buffer.from(envelope.data, "base64url");
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error("Backup decryption failed: invalid encryption parameters.");
  }
  try {
    const decipher = createDecipheriv(BACKUP_ENCRYPTION_ALGORITHM, key, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]);
  } catch {
    throw new Error("Backup decryption failed: wrong key or damaged file.");
  }
}
