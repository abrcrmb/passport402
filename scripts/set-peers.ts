/**
 * Set LayerZero peers on both sides:
 *   - Arbitrum Sepolia: PassportRouter.setPeer(stellarEid, settlementPeer)
 *   - Stellar testnet:  PassportSettlement.set_peer(arbitrumEid, routerPeer)
 *
 * Needs DEPLOYER_PRIVATE_KEY and STELLAR_DEPLOY_SECRET (testnet only).
 * Verifies both peers after the transactions and updates deployments/testnet.json.
 */
import { execFileSync } from "node:child_process";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildStellarInvocation } from "./lib/stellar-cli.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const deploymentsPath = resolve(root, "deployments/testnet.json");

type Deployments = {
  arbitrumSepolia: { eid: number; router: string };
  stellar: {
    rpcUrl: string;
    networkPassphrase: string;
    eid: number;
    settlement: string;
    settlementPeerBytes32: string;
    evmRouterPeerBytes32: string;
  };
};

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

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
  const body = Buffer.concat([Buffer.from([0x30]), publicKey]);
  const crc = crc16Xmodem(body);
  return base32Encode(Buffer.concat([body, Buffer.from([crc & 0xff, (crc >> 8) & 0xff])]));
}

function normalizeHex(value: string): string {
  return (value.trim().split(/\s+/)[0] ?? "").toLowerCase().replaceAll("0x", "");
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
const arbRpcUrl = process.env.ARBITRUM_RPC_URL || "https://sepolia-rollup.arbitrum.io/rpc";
const stellarRpcUrl =
  process.env.STELLAR_RPC_URL || stellar.rpcUrl || "https://soroban-testnet.stellar.org";
const passphrase = stellar.networkPassphrase || "Test SDF Network ; September 2015";
const evmPrivateKey = requireEnv("DEPLOYER_PRIVATE_KEY");
const stellarSecret = requireEnv("STELLAR_DEPLOY_SECRET");

if (!arb.router) throw new Error("arbitrumSepolia.router is empty. Run npm run deploy:evm first.");
if (!stellar.settlement) {
  throw new Error("stellar.settlement is empty. Run npm run deploy:stellar first.");
}
if (!stellar.settlementPeerBytes32) {
  throw new Error("stellar.settlementPeerBytes32 is empty. Run npm run deploy:stellar first.");
}
if (!arb.eid || !stellar.eid) throw new Error("Missing LayerZero EIDs in deployments/testnet.json.");

const routerPeer = `0x${"0".repeat(24)}${arb.router.slice(2).toLowerCase()}`;
const settlementPeer = stellar.settlementPeerBytes32.toLowerCase();
const stellarOwner = accountFromSecret(stellarSecret);

console.log("1/2 Set Stellar peer on PassportRouter (Arbitrum Sepolia)...");
const evmOutput = execFileSync(
  "cast",
  [
    "send",
    arb.router,
    "setPeer(uint32,bytes32)",
    String(stellar.eid),
    settlementPeer,
    "--rpc-url",
    arbRpcUrl,
    "--private-key",
    evmPrivateKey,
    "--json",
  ],
  { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
);
const evmReceipt = JSON.parse(evmOutput) as { status?: string; transactionHash?: string };
if (evmReceipt.status !== "0x1" && evmReceipt.status !== "1") {
  throw new Error(`Router setPeer failed (status ${String(evmReceipt.status)}).`);
}

console.log("2/2 Set EVM peer on PassportSettlement (Stellar testnet)...");
const setPeerInvocation = buildStellarInvocation({
  args: [
    "contract",
    "invoke",
    "--id",
    stellar.settlement,
    "--rpc-url",
    stellarRpcUrl,
    "--network-passphrase",
    passphrase,
    "--",
    "set_peer",
    "--eid",
    String(arb.eid),
    "--peer",
    JSON.stringify(routerPeer.slice(2)),
    "--operator",
    stellarOwner,
  ],
  sourceAccount: stellarSecret,
  signWithKey: process.env.STELLAR_OWNER2_SECRET,
});
execFileSync("stellar", setPeerInvocation.args, {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 16 * 1024 * 1024,
  env: setPeerInvocation.env,
});

// Verify the EVM side.
const evmPeerView = execFileSync(
  "cast",
  ["call", arb.router, "stellarPeer()(bytes32)", "--rpc-url", arbRpcUrl],
  { encoding: "utf8" },
).trim();
const evmEidView = execFileSync(
  "cast",
  ["call", arb.router, "stellarEid()(uint32)", "--rpc-url", arbRpcUrl],
  { encoding: "utf8" },
).trim();
if (normalizeHex(evmPeerView) !== normalizeHex(settlementPeer)) {
  throw new Error(`Router stellarPeer mismatch: got ${evmPeerView}, expected ${settlementPeer}`);
}
if (evmEidView.split(/\s+/)[0] !== String(stellar.eid)) {
  throw new Error(`Router stellarEid mismatch: got ${evmEidView}, expected ${stellar.eid}`);
}

// Verify the Stellar side.
const peerViewInvocation = buildStellarInvocation({
  args: [
    "contract",
    "invoke",
    "--id",
    stellar.settlement,
    "--rpc-url",
    stellarRpcUrl,
    "--network-passphrase",
    passphrase,
    "--send=no",
    "--",
    "peer",
    "--eid",
    String(arb.eid),
  ],
  sourceAccount: stellarOwner,
});
const stellarPeerView = execFileSync("stellar", peerViewInvocation.args, {
  cwd: root,
  encoding: "utf8",
  maxBuffer: 16 * 1024 * 1024,
  env: peerViewInvocation.env,
});
if (!normalizeHex(stellarPeerView).includes(normalizeHex(routerPeer))) {
  throw new Error(`Settlement peer mismatch: got ${stellarPeerView.trim()}, expected ${routerPeer}`);
}

stellar.evmRouterPeerBytes32 = routerPeer;
writeFileSync(deploymentsPath, `${JSON.stringify(deployments, null, 2)}\n`);

console.log("");
console.log("Peers set on both sides");
console.log(`  Arbitrum Sepolia router: ${arb.router}`);
console.log(`    -> Stellar EID ${stellar.eid}, peer ${settlementPeer}`);
console.log(`    tx: https://sepolia.arbiscan.io/tx/${String(evmReceipt.transactionHash)}`);
console.log(`  Stellar settlement:      ${stellar.settlement}`);
console.log(`    -> Arbitrum EID ${arb.eid}, peer ${routerPeer}`);
console.log("Next: npm run fund");
