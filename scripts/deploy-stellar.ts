/**
 * Deploy PassportSettlement on Stellar testnet.
 *
 * Builds the WASM, deploys with the Stellar CLI, then writes the contract ID
 * and its 32-byte LayerZero peer payload back to deployments/testnet.json.
 * Needs STELLAR_DEPLOY_SECRET (testnet only) and arbitrumSepolia.router.
 */
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildStellarInvocation } from "./lib/stellar-cli.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const deploymentsPath = resolve(root, "deployments/testnet.json");
const evidencePath = resolve(root, "docs/evidence.md");
const contractsStellar = resolve(root, "contracts-stellar");
const builtWasmPath = resolve(
  contractsStellar,
  "target/wasm32v1-none/release/passport_settlement.wasm",
);
const wasmArg = process.argv.indexOf("--wasm");
const externalWasm = wasmArg >= 0 ? process.argv[wasmArg + 1] : process.env.SETTLEMENT_WASM;
const wasmPath = externalWasm ? resolve(root, externalWasm) : builtWasmPath;

type Deployments = {
  arbitrumSepolia: { chainId: number; eid: number; router: string };
  stellar: {
    rpcUrl: string;
    networkPassphrase: string;
    eid: number;
    endpointV2: string;
    usdcSac: string;
    settlement: string;
    settlementPeerBytes32: string;
  };
};

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const DEFAULT_MAX_INVOICE_AMOUNT7 = "10000000"; // 1 USDC (7 dp)

function loadEnv(): void {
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

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Put it in .env (testnet only).`);
  return value;
}

function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of text.toUpperCase()) {
    const index = BASE32.indexOf(ch);
    if (index < 0) throw new Error("Invalid base32 character in StrKey.");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function strkeyEncode(versionByte: number, payload: Uint8Array): string {
  const body = Buffer.concat([Buffer.from([versionByte]), Buffer.from(payload)]);
  const crc = crc16Xmodem(body);
  return base32Encode(Buffer.concat([body, Buffer.from([crc & 0xff, (crc >> 8) & 0xff])]));
}

/** Derive the G... account address from an S... secret seed. */
function accountFromSecret(secret: string): string {
  const raw = base32Decode(secret.trim());
  if (raw.length !== 35 || raw[0] !== 0x90) {
    throw new Error("STELLAR_DEPLOY_SECRET is not a valid Stellar secret key.");
  }
  const seed = raw.subarray(1, 33);
  const der = Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    seed,
  ]);
  const privateKey = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  const publicDer = createPublicKey(privateKey).export({ format: "der", type: "spki" }) as Buffer;
  const publicKey = publicDer.subarray(publicDer.length - 32);
  return strkeyEncode(0x30, publicKey);
}

/** Convert a C... contract ID to its 0x-prefixed 32-byte LayerZero peer. */
function contractIdToPeer(contractId: string): string {
  const raw = base32Decode(contractId.trim());
  if (raw.length !== 35 || raw[0] !== 0x10) {
    throw new Error(`Invalid Stellar contract ID: ${contractId}`);
  }
  const body = raw.subarray(0, 33);
  const crc = crc16Xmodem(body);
  if (raw[33] !== (crc & 0xff) || raw[34] !== ((crc >> 8) & 0xff)) {
    throw new Error(`Invalid Stellar contract ID checksum: ${contractId}`);
  }
  return `0x${raw.subarray(1, 33).toString("hex")}`;
}

function routerAddressToPeer(router: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(router)) {
    throw new Error(`arbitrumSepolia.router is not an EVM address: ${router}`);
  }
  return `0x${"0".repeat(24)}${router.slice(2).toLowerCase()}`;
}

function appendEvidence(line: string): void {
  const current = existsSync(evidencePath) ? readFileSync(evidencePath, "utf8") : "";
  const prefix = current.length === 0 ? "" : current.endsWith("\n") ? "" : "\n";
  writeFileSync(evidencePath, `${current}${prefix}${line}\n`);
}

function redactSecrets(text: string): string {
  let out = text;
  for (const name of [
    "DEPLOYER_PRIVATE_KEY",
    "STELLAR_DEPLOY_SECRET",
    "DEMO_AGENT_PRIVATE_KEY",
    "OPERATOR_STELLAR_SECRET",
    "STELLAR_OWNER2_SECRET",
    "OWNER2_PRIVATE_KEY",
  ]) {
    const value = process.env[name];
    if (value) out = out.split(value).join("<redacted>");
  }
  return out;
}

loadEnv();

process.on("uncaughtException", (error: unknown) => {
  console.error(redactSecrets(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
process.on("unhandledRejection", (error: unknown) => {
  console.error(redactSecrets(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});

const deployments = JSON.parse(readFileSync(deploymentsPath, "utf8")) as Deployments;
const arb = deployments.arbitrumSepolia;
const stellar = deployments.stellar;
const secret = requireEnv("STELLAR_DEPLOY_SECRET");
const rpcUrl = process.env.STELLAR_RPC_URL || stellar.rpcUrl || "https://soroban-testnet.stellar.org";
const passphrase = stellar.networkPassphrase || "Test SDF Network ; September 2015";

if (!arb.router) {
  throw new Error("arbitrumSepolia.router is empty. Run npm run deploy:evm first.");
}
if (!arb.eid) throw new Error("deployments/testnet.json is missing arbitrumSepolia.eid.");
if (!stellar.endpointV2 || !stellar.usdcSac) {
  throw new Error("deployments/testnet.json is missing stellar.endpointV2 or usdcSac.");
}

const owner = accountFromSecret(secret);
const routerPeer = routerAddressToPeer(arb.router);

if (!externalWasm) {
  console.log("Building PassportSettlement WASM...");
  execFileSync(
    "cargo",
    ["build", "--target", "wasm32v1-none", "--release", "-p", "passport-settlement"],
    { cwd: contractsStellar, stdio: "inherit" },
  );
}
if (!existsSync(wasmPath)) {
  throw new Error(`WASM not found at ${wasmPath}.`);
}
const wasmSha256 = createHash("sha256").update(readFileSync(wasmPath)).digest("hex");
console.log(`Using WASM: ${wasmPath} (sha256 ${wasmSha256})`);
const deployInvocation = buildStellarInvocation({
  args: [
    "contract",
    "deploy",
    "--wasm",
    wasmPath,
    "--rpc-url",
    rpcUrl,
    "--network-passphrase",
    passphrase,
    "--",
    "--owner",
    owner,
    "--endpoint",
    stellar.endpointV2,
    "--usdc",
    stellar.usdcSac,
    "--evm-eid",
    String(arb.eid),
    "--evm-router",
    routerPeer.slice(2),
    "--max-invoice-amount7",
    DEFAULT_MAX_INVOICE_AMOUNT7,
  ],
  sourceAccount: secret,
  signWithKey: process.env.STELLAR_OWNER2_SECRET,
});
const stdout = execFileSync("stellar", deployInvocation.args, {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 16 * 1024 * 1024,
  env: deployInvocation.env,
});

const contractId = stdout
  .split(/\s+/)
  .map((token) => token.match(/^C[A-Z2-7]{55}$/)?.[0])
  .filter((token): token is string => Boolean(token))
  .pop();
if (!contractId) {
  throw new Error(`Could not read the contract ID from stellar deploy output:\n${stdout}`);
}

const settlementPeer = contractIdToPeer(contractId);
stellar.settlement = contractId;
stellar.settlementPeerBytes32 = settlementPeer;
writeFileSync(deploymentsPath, `${JSON.stringify(deployments, null, 2)}\n`);

const date = new Date().toISOString().slice(0, 10);
appendEvidence(
  `- ${date} - deploy PassportSettlement v0.2.0 on Stellar testnet: \`${contractId}\` (WASM sha256 \`${wasmSha256}\`, release metadata: source_repo github:abrcrmb/passport402, cliver 30.1.0, rsver 1.101.0, rssdkver 25.1.1) - https://stellar.expert/explorer/testnet/contract/${contractId}`,
);

console.log("");
console.log("PassportSettlement deployed on Stellar testnet");
console.log(`  owner:      ${owner}`);
console.log(`  settlement: ${contractId}`);
console.log(`  peer:       ${settlementPeer}`);
console.log(`  explorer:   https://stellar.expert/explorer/testnet/contract/${contractId}`);
console.log("Next: npm run set-peers");
