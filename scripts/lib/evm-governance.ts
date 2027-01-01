/**
 * Shared helpers for the local/testnet EVM Safe 2-of-3 and timelock scripts.
 *
 * Nothing here sends a transaction by itself. Deploy/execute scripts default
 * to dry-run and require an explicit `--broadcast` flag before `cast send`.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { runCastWithKey } from "./cast-cli.ts";

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
export const DEFAULT_ARBITRUM_SEPOLIA_RPC = "https://sepolia-rollup.arbitrum.io/rpc";
export const ARBITRUM_SEPOLIA_CHAIN_ID = 421614;

export type Deployment = Record<string, any>;

export type CastReceipt = {
  status?: string;
  transactionHash?: string;
  contractAddress?: string;
  logs?: Array<{
    address?: string;
    topics?: string[];
    data?: string;
  }>;
};

export function loadEnv(root: string): void {
  const envPath = resolve(root, ".env");
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export function argsList(): string[] {
  return process.argv.slice(2);
}

export function hasFlag(name: string): boolean {
  return argsList().includes(name);
}

export function argValue(name: string): string | undefined {
  const args = argsList();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === name) return args[i + 1];
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return undefined;
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Put it in .env (testnet only).`);
  return value;
}

export function redactSecrets(text: string, secretEnvNames: string[]): string {
  let out = text;
  for (const name of secretEnvNames) {
    const value = process.env[name];
    if (value) out = out.split(value).join("<redacted>");
  }
  return out;
}

export function assertAddress(value: string, label: string): string {
  const trimmed = value.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
    throw new Error(`${label} is not a valid 20-byte EVM address.`);
  }
  return trimmed;
}

export function assertPrivateKey(value: string, label: string): string {
  const trimmed = value.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(trimmed)) {
    throw new Error(`${label} must be a 0x-prefixed 32-byte testnet key.`);
  }
  return trimmed;
}

export function cast(args: string[], cwd?: string): string {
  return execFileSync("cast", args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    cwd,
  }).trim();
}

export function castSend(privateKey: string, rpcUrl: string, args: string[]): CastReceipt {
  const output = runCastWithKey(privateKey, [
    "send",
    "--rpc-url",
    rpcUrl,
    "--json",
    ...args,
  ]);
  let receipt: CastReceipt;
  try {
    receipt = JSON.parse(output) as CastReceipt;
  } catch {
    throw new Error("cast send returned invalid JSON.");
  }
  if (!receipt.transactionHash) throw new Error("cast send returned no transactionHash.");
  if (receipt.status !== "0x1" && receipt.status !== "1") {
    throw new Error(`Transaction failed (status ${String(receipt.status)}): ${receipt.transactionHash}`);
  }
  return receipt;
}

export function deriveAddress(privateKey: string): string {
  const address = runCastWithKey(privateKey, ["wallet", "address"]);
  return assertAddress(address, "Derived address");
}

export function parseJson(output: string): unknown {
  try {
    return JSON.parse(output) as unknown;
  } catch {
    throw new Error("cast returned invalid JSON.");
  }
}

export function parseAddressArray(output: string): string[] {
  const parsed = parseJson(output);
  let values: unknown = parsed;
  // cast call --json wraps return values in an array; unwrap a single array result.
  if (Array.isArray(values) && values.length === 1 && Array.isArray(values[0])) {
    values = values[0];
  }
  return Array.isArray(values) ? values.map(String) : [];
}

export function assertChainId(rpcUrl: string, expectedChainId: number): void {
  const actual = Number(cast(["chain-id", "--rpc-url", rpcUrl]).trim());
  if (actual !== expectedChainId) {
    throw new Error(`RPC chain ID ${actual} does not match expected testnet chain ID ${expectedChainId}.`);
  }
}

export function readDeployment(root: string): Deployment {
  const path = resolve(root, "deployments/testnet.json");
  if (!existsSync(path)) throw new Error("deployments/testnet.json is missing.");
  return JSON.parse(readFileSync(path, "utf8")) as Deployment;
}

export function requireTestnetDeployment(deployment: Deployment): void {
  if (deployment.network !== "testnet") {
    throw new Error("These scripts only support the testnet deployment.");
  }
  if (!deployment.arbitrumSepolia || typeof deployment.arbitrumSepolia !== "object") {
    throw new Error("deployments/testnet.json is missing arbitrumSepolia.");
  }
}

export function writeDeployment(root: string, deployment: Deployment): void {
  writeFileSync(resolve(root, "deployments/testnet.json"), `${JSON.stringify(deployment, null, 2)}\n`);
}

export function appendEvidence(root: string, line: string): void {
  const path = resolve(root, "docs/evidence.md");
  const current = existsSync(path) ? readFileSync(path, "utf8") : "";
  const prefix = current.length === 0 ? "" : current.endsWith("\n") ? "" : "\n";
  writeFileSync(path, `${current}${prefix}${line}\n`);
}

export function loadForgeBytecode(root: string, relativeOutPath: string): string {
  const path = resolve(root, "contracts-evm/out", relativeOutPath);
  if (!existsSync(path)) {
    throw new Error(`Forge artifact missing: ${relativeOutPath}. Run npm run build:evm first.`);
  }
  const raw = JSON.parse(readFileSync(path, "utf8")) as {
    bytecode?: string | { object?: string };
  };
  const bytecode =
    typeof raw.bytecode === "string" ? raw.bytecode : (raw.bytecode?.object ?? "");
  if (!bytecode || bytecode === "0x") {
    throw new Error(`Empty bytecode in Forge artifact ${relativeOutPath}.`);
  }
  return bytecode;
}

export function loadSafeBytecode(root: string, relativeArtifactPath: string): string {
  const path = resolve(
    root,
    "node_modules/@safe-global/safe-smart-account/build/artifacts/contracts",
    relativeArtifactPath,
  );
  if (!existsSync(path)) {
    throw new Error(
      `Safe artifact missing: ${relativeArtifactPath}. Run npm install to install @safe-global/safe-smart-account.`,
    );
  }
  const raw = JSON.parse(readFileSync(path, "utf8")) as { bytecode?: string };
  if (!raw.bytecode || raw.bytecode === "0x") {
    throw new Error(`Empty bytecode in Safe artifact ${relativeArtifactPath}.`);
  }
  return raw.bytecode;
}
