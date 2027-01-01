/**
 * Run cast without putting private keys in process arguments.
 *
 * Each key is written to an encrypted temporary keystore (Web3 Secret Storage
 * v3). cast reads the keystore path and password file path from environment
 * variables (ETH_KEYSTORE / ETH_PASSWORD). The temporary files are deleted on
 * process exit.
 */
import { execFileSync } from "node:child_process";
import { createCipheriv, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keccak256 } from "viem";

export const CAST_KEYSTORE_ENV = "ETH_KEYSTORE";
export const CAST_PASSWORD_ENV = "ETH_PASSWORD";

const FORBIDDEN_KEY_FLAGS = new Set([
  "--private-key",
  "--keystore",
  "--password",
  "--password-file",
  "--account",
  "--mnemonic",
  "--mnemonic-path",
  "--interactive",
  "-i",
]);

const INHERITED_SIGNER_ENV = [
  CAST_KEYSTORE_ENV,
  CAST_PASSWORD_ENV,
  "ETH_KEYSTORE_ACCOUNT",
  "ETH_FROM",
  "CAST_UNSAFE_PASSWORD",
  "CAST_PASSWORD",
  "KEYSTORE_PASSWORD",
];

export interface CastInvocation {
  args: string[];
  env: NodeJS.ProcessEnv;
}

interface TempKeystore {
  dir: string;
  keystorePath: string;
  passwordFile: string;
}

const keystores = new Map<string, TempKeystore>();
let exitHookInstalled = false;

function normalizePrivateKey(privateKey: string): string {
  const key = privateKey.trim();
  const body = key.startsWith("0x") ? key.slice(2) : key;
  if (!/^[0-9a-fA-F]{64}$/.test(body)) {
    throw new Error("Private key must be a 32-byte testnet key.");
  }
  return body.toLowerCase();
}

function createTempKeystore(normalizedKey: string): TempKeystore {
  const dir = mkdtempSync(join(tmpdir(), "passport402-cast-"));
  chmodSync(dir, 0o700);

  const password = randomBytes(32).toString("hex");
  const salt = randomBytes(32);
  const iv = randomBytes(16);
  const derivedKey = scryptSync(Buffer.from(password, "utf8"), salt, 32, {
    N: 8192,
    r: 8,
    p: 1,
  });
  const cipher = createCipheriv("aes-128-ctr", derivedKey.subarray(0, 16), iv);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.from(normalizedKey, "hex")),
    cipher.final(),
  ]);
  const mac = keccak256(
    Buffer.concat([derivedKey.subarray(16, 32), ciphertext]),
  ).slice(2);
  const keystore = {
    crypto: {
      cipher: "aes-128-ctr",
      cipherparams: { iv: iv.toString("hex") },
      ciphertext: ciphertext.toString("hex"),
      kdf: "scrypt",
      kdfparams: {
        dklen: 32,
        n: 8192,
        p: 1,
        r: 8,
        salt: salt.toString("hex"),
      },
      mac,
    },
    id: randomUUID(),
    version: 3,
  };

  const keystorePath = join(dir, "key.json");
  const passwordFile = join(dir, "password");
  writeFileSync(keystorePath, JSON.stringify(keystore), { mode: 0o600 });
  writeFileSync(passwordFile, password, { mode: 0o600 });
  chmodSync(keystorePath, 0o600);
  chmodSync(passwordFile, 0o600);
  return { dir, keystorePath, passwordFile };
}

function cleanupKeystore(keystore: TempKeystore): void {
  rmSync(keystore.dir, { recursive: true, force: true });
}

export function cleanupCastKeystores(): void {
  for (const keystore of keystores.values()) {
    cleanupKeystore(keystore);
  }
  keystores.clear();
}

function getTempKeystore(normalizedKey: string): TempKeystore {
  const existing = keystores.get(normalizedKey);
  if (existing) return existing;
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once("exit", cleanupCastKeystores);
  }
  const keystore = createTempKeystore(normalizedKey);
  keystores.set(normalizedKey, keystore);
  return keystore;
}

export function buildCastInvocation(input: {
  args: string[];
  privateKey: string;
  baseEnv?: NodeJS.ProcessEnv;
}): CastInvocation {
  for (const arg of input.args) {
    const flag = arg.split("=", 1)[0] ?? arg;
    if (FORBIDDEN_KEY_FLAGS.has(flag)) {
      throw new Error(
        `Do not pass cast key flag ${flag} as a process argument. Use the temporary keystore instead.`,
      );
    }
  }
  const normalizedKey = normalizePrivateKey(input.privateKey);
  const keystore = getTempKeystore(normalizedKey);
  const env: NodeJS.ProcessEnv = { ...(input.baseEnv ?? process.env) };
  for (const name of INHERITED_SIGNER_ENV) delete env[name];
  env[CAST_KEYSTORE_ENV] = keystore.keystorePath;
  env[CAST_PASSWORD_ENV] = keystore.passwordFile;
  return { args: [...input.args], env };
}

function redactPrivateKey(text: string, privateKey: string): string {
  let out = text;
  for (const value of [privateKey, privateKey.replace(/^0x/i, ""), `0x${privateKey.replace(/^0x/i, "")}`]) {
    if (value) out = out.split(value).join("<redacted>");
  }
  return out;
}

export function runCastWithKey(
  privateKey: string,
  args: string[],
  options?: { cwd?: string; baseEnv?: NodeJS.ProcessEnv },
): string {
  const invocation = buildCastInvocation({
    args,
    privateKey,
    baseEnv: options?.baseEnv,
  });
  try {
    return execFileSync("cast", invocation.args, {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      cwd: options?.cwd,
      env: invocation.env,
    }).trim();
  } catch (error: unknown) {
    if (error instanceof Error) {
      error.message = redactPrivateKey(error.message, privateKey);
    }
    throw error;
  }
}
