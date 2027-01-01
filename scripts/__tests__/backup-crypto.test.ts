import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  backupKeyFromSecret,
  decryptBackupBytes,
  encryptBackupBytes,
  isEncryptedBackupBytes,
} from "../lib/backup-crypto.ts";

const KEY = randomBytes(32).toString("base64url");
const OTHER_KEY = randomBytes(32).toString("base64url");

describe("backup crypto", () => {
  it("encrypts and decrypts backup bytes with AES-256-GCM", () => {
    const plaintext = Buffer.from('{"schemaVersion":1,"tables":{}}\n', "utf8");
    const encrypted = encryptBackupBytes(plaintext, KEY);
    expect(encrypted.equals(plaintext)).toBe(false);
    expect(isEncryptedBackupBytes(encrypted)).toBe(true);
    expect(isEncryptedBackupBytes(plaintext)).toBe(false);
    expect(decryptBackupBytes(encrypted, KEY).equals(plaintext)).toBe(true);
    expect(encrypted.toString("utf8")).not.toContain("schemaVersion\":1,\"tables");
  });

  it("rejects a wrong key and tampered ciphertext", () => {
    const encrypted = encryptBackupBytes(Buffer.from("secret rows"), KEY);
    expect(() => decryptBackupBytes(encrypted, OTHER_KEY)).toThrow(/wrong key or damaged/);
    const envelope = JSON.parse(encrypted.toString("utf8")) as { data: string };
    const tampered = Buffer.from(
      JSON.stringify({ ...envelope, data: Buffer.from("tampered").toString("base64url") }),
      "utf8",
    );
    expect(() => decryptBackupBytes(tampered, KEY)).toThrow(/wrong key or damaged/);
  });

  it("validates key shape", () => {
    expect(backupKeyFromSecret(KEY).length).toBe(32);
    expect(() => backupKeyFromSecret("")).toThrow(/empty/);
    expect(() => backupKeyFromSecret("short")).toThrow(/32-byte/);
  });
});
