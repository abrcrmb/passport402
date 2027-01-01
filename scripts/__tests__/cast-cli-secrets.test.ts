import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createDecipheriv, scryptSync } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { keccak256 } from "viem";
import {
  buildCastInvocation,
  CAST_KEYSTORE_ENV,
  CAST_PASSWORD_ENV,
  cleanupCastKeystores,
} from "../lib/cast-cli.ts";

const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const TEST_KEY_BODY = TEST_KEY.slice(2).toLowerCase();

describe("cast CLI secret handling", () => {
  it("passes EVM keys only through an encrypted temporary keystore", () => {
    cleanupCastKeystores();
    const baseEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      [CAST_KEYSTORE_ENV]: "/old/keystore",
      [CAST_PASSWORD_ENV]: "/old/password",
      ETH_KEYSTORE_ACCOUNT: "old-account",
      ETH_FROM: "0x0000000000000000000000000000000000000001",
      CAST_UNSAFE_PASSWORD: "old-password",
    };
    const invocation = buildCastInvocation({
      args: ["send", "0x0000000000000000000000000000000000000002", "pay()", "--json"],
      privateKey: TEST_KEY,
      baseEnv,
    });
    expect(invocation.args.join(" ")).not.toContain(TEST_KEY);
    expect(invocation.args.join(" ")).not.toContain(TEST_KEY_BODY);
    expect(invocation.env.ETH_KEYSTORE_ACCOUNT).toBeUndefined();
    expect(invocation.env.ETH_FROM).toBeUndefined();
    expect(invocation.env.CAST_UNSAFE_PASSWORD).toBeUndefined();
    expect(invocation.env.PATH).toBe(process.env.PATH);

    const keystorePath = invocation.env[CAST_KEYSTORE_ENV];
    const passwordFile = invocation.env[CAST_PASSWORD_ENV];
    expect(keystorePath).toBeTruthy();
    expect(passwordFile).toBeTruthy();
    expect(keystorePath).not.toContain(TEST_KEY_BODY);
    expect(passwordFile).not.toContain(TEST_KEY_BODY);
    expect(existsSync(keystorePath as string)).toBe(true);
    expect(existsSync(passwordFile as string)).toBe(true);

    const rawKeystore = readFileSync(keystorePath as string, "utf8");
    expect(rawKeystore).not.toContain(TEST_KEY_BODY);
    const keystore = JSON.parse(rawKeystore) as {
      crypto: {
        cipher: string;
        cipherparams: { iv: string };
        ciphertext: string;
        kdf: string;
        kdfparams: { dklen: number; n: number; p: number; r: number; salt: string };
        mac: string;
      };
      version: number;
    };
    expect(keystore.version).toBe(3);
    expect(keystore.crypto.kdf).toBe("scrypt");

    const password = readFileSync(passwordFile as string, "utf8");
    const params = keystore.crypto.kdfparams;
    const derivedKey = scryptSync(Buffer.from(password, "utf8"), Buffer.from(params.salt, "hex"), params.dklen, {
      N: params.n,
      r: params.r,
      p: params.p,
    });
    const ciphertext = Buffer.from(keystore.crypto.ciphertext, "hex");
    const mac = keystore.crypto.mac;
    expect(keystore.crypto.mac).toBeTruthy();
    expect(mac).not.toContain(TEST_KEY_BODY);
    expect(mac).toHaveLength(64);
    const expectedMac = keccak256(
      Buffer.concat([derivedKey.subarray(16, 32), ciphertext]),
    ).slice(2);
    expect(mac).toBe(expectedMac);

    const decipher = createDecipheriv(
      "aes-128-ctr",
      derivedKey.subarray(0, 16),
      Buffer.from(keystore.crypto.cipherparams.iv, "hex"),
    );
    const recovered = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("hex");
    expect(recovered).toBe(TEST_KEY_BODY);

    const tempDir = join(keystorePath as string, "..");
    cleanupCastKeystores();
    expect(existsSync(tempDir)).toBe(false);
  });

  it("rejects cast key flags in process arguments", () => {
    for (const flag of [
      "--private-key",
      "--keystore",
      "--password",
      "--password-file",
      "--account",
      "--mnemonic",
      "--interactive",
    ]) {
      expect(() =>
        buildCastInvocation({
          args: ["send", flag, TEST_KEY],
          privateKey: TEST_KEY,
        }),
      ).toThrow(/process argument/);
      expect(() =>
        buildCastInvocation({
          args: ["send", `${flag}=${TEST_KEY}`],
          privateKey: TEST_KEY,
        }),
      ).toThrow(/process argument/);
    }
    cleanupCastKeystores();
  });

  it("does not create a keystore for an invalid key", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "cast-cli-test-"));
    try {
      expect(() =>
        buildCastInvocation({
          args: ["wallet", "address"],
          privateKey: "not-a-key",
          baseEnv: { PATH: process.env.PATH, TMPDIR: tempRoot },
        }),
      ).toThrow(/32-byte testnet key/);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it("keeps EVM key flags out of scripts that sign or send transactions", () => {
    const scripts = [
      "deploy-evm.ts",
      "deploy-multisig.ts",
      "gate-pay.ts",
      "set-peers.ts",
      "fund.ts",
      "refund.ts",
      "safe-2of3-exec.ts",
      "deploy-safe-2of3.ts",
      "deploy-timelock.ts",
      "lib/evm-governance.ts",
    ];
    for (const file of scripts) {
      const source = readFileSync(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");
      expect(source, file).not.toMatch(/--private-key\b/);
      expect(source, file).not.toMatch(/--keystore\b/);
      expect(source, file).not.toMatch(/--password(?:-file)?\b/);
    }
  });
});
