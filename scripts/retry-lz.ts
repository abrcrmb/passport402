/**
 * Deliver a stuck LayerZero message with one command (testnet only).
 *
 * Usage:
 *   npm run retry-lz -- --invoice <invoiceId> [--dry-run] [--force] [--no-record]
 *   npm run retry-lz -- --tx <arbitrumTxHash> [--dry-run] [--force] [--no-record]
 *
 * --invoice looks up lzGuid (or baseTx) in the local seller DB (data/passport.db).
 *
 * 1. Read the message from LayerZero Scan (/v1/messages/guid/<guid> or /tx/<hash>).
 * 2. Stop when the message is already DELIVERED (use --force to re-check).
 * 3. Check the origin (router, peer, nonce), decode the message and compare the
 *    Scan DVN proof hash with `inbound_payload_hash` on Stellar EndpointV2.
 * 4. Simulate `lz_receive` from the settlement owner, then send it.
 * 5. Wait for `is_paid` and append a line to docs/evidence.md.
 *
 * Needs STELLAR_DEPLOY_SECRET (the settlement owner) and XLM for the fee.
 * Never prints a secret. Exits 1 on any failure.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { decodeMessage } from "../packages/sdk/src/codec.ts";
import { openInvoiceDb } from "../packages/sdk/src/db.ts";
import { loadDeployment } from "../packages/sdk/src/deployment.ts";
import { createStellarReaderFromDeployment } from "../packages/sdk/src/stellar.ts";
import type { Deployment } from "../packages/sdk/src/types.ts";
import {
  buildStellarInvocation,
  redactStellarEnvSecrets,
  type StellarInvocation,
} from "./lib/stellar-cli.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const evidencePath = resolve(root, "docs/evidence.md");

const DEFAULT_SCAN_API = "https://scan-testnet.layerzero-api.com/v1/messages";
const DEFAULT_HORIZON_URL = "https://horizon-testnet.stellar.org";

type ScanMessage = {
  guid?: string;
  status?: { name?: string; message?: string };
  pathway?: {
    srcEid?: number;
    dstEid?: number;
    nonce?: number;
    sender?: { address?: string };
    receiver?: { address?: string };
  };
  source?: { tx?: { txHash?: string; payload?: string } };
  destination?: { status?: string; tx?: { txHash?: string; blockNumber?: number } };
  verification?: {
    dvn?: { dvns?: Record<string, { status?: string; proof?: { payloadHash?: string } }> };
  };
};

type HorizonTx = {
  fee_charged?: string;
  ledger?: number;
  created_at?: string;
  successful?: boolean;
};

type StellarResult = { status: number | null; output: string };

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
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Put it in .env (testnet only).`);
  return value;
}

function redactSecrets(text: string): string {
  let out = text;
  for (const name of [
    "DEPLOYER_PRIVATE_KEY",
    "STELLAR_DEPLOY_SECRET",
    "STELLAR_RETRY_SECRET",
    "DEMO_AGENT_PRIVATE_KEY",
    "OPERATOR_STELLAR_SECRET",
    "STELLAR_OWNER2_SECRET",
    "OWNER2_PRIVATE_KEY",
    "STELLAR_ACCOUNT",
    "STELLAR_SIGN_WITH_KEY",
  ]) {
    const value = process.env[name];
    if (value) out = out.split(value).join("<redacted>");
  }
  return out;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function argValue(name: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === name) return args[i + 1];
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return undefined;
}

function hasFlag(name: string): boolean {
  return process.argv.slice(2).includes(name);
}

function positionalTx(): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg.startsWith("-")) {
      if (!arg.includes("=") && ["--tx", "--invoice", "--scan-api", "--scan-url", "--horizon-url"].includes(arg)) i += 1;
      continue;
    }
    return arg;
  }
  return undefined;
}

function normalizeTxHash(value: string): string {
  const hex = value.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error("--tx must be a 32-byte Arbitrum transaction hash (0x + 64 hex).");
  return `0x${hex}`;
}

function normalizeInvoiceId(value: string): string {
  const hex = value.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error("--invoice must be a 32-byte invoice id (0x + 64 hex).");
  return `0x${hex}`;
}

function optionalTx(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hex = value.trim().replace(/^0x/i, "").toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? `0x${hex}` : null;
}

function localDbPath(): string {
  const dataDir = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(root, "data");
  return resolve(dataDir, "passport.db");
}

/** Look up a local seller DB invoice (lzGuid or baseTx). Returns null when the DB or row is missing. */
async function findLocalInvoice(
  invoiceId: string,
): Promise<{ lzGuid: string | null; baseTx: string | null } | null> {
  const dbPath = localDbPath();
  if (!existsSync(dbPath)) return null;
  const db = openInvoiceDb(dbPath);
  try {
    const invoice = (await db.getInvoice(invoiceId)) ?? (await db.getInvoice(invoiceId.toLowerCase()));
    return invoice ? { lzGuid: invoice.lzGuid, baseTx: invoice.baseTx } : null;
  } finally {
    await db.close();
  }
}

/** 32-byte hex without 0x, lower case, or null when invalid. */
function hex32(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hex = value.trim().replace(/^0x/i, "").toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

/** Like hex32, but left-pads a 20-byte EVM address (LayerZero Scan sender) to 32 bytes. */
function paddedHex32(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hex = value.trim().replace(/^0x/i, "").toLowerCase();
  if (/^[0-9a-f]{40}$/.test(hex)) return `${"0".repeat(24)}${hex}`;
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

function short(value: string, head = 10, tail = 6): string {
  return value.length <= head + tail ? value : `${value.slice(0, head)}...${value.slice(-tail)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

function tailLines(output: string, count = 8): string {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(-count)
    .join(" | ");
}

function runStellar(invocation: StellarInvocation): StellarResult {
  const result = spawnSync("stellar", invocation.args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: invocation.env,
  });
  if (result.error) {
    throw new Error(
      `Could not run the stellar CLI: ${redactStellarEnvSecrets(result.error.message, invocation.env)}`,
    );
  }
  const raw = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  return { status: result.status, output: redactStellarEnvSecrets(raw, invocation.env) };
}

function invokeArgs(p: {
  contract: string;
  sourceAccount: string;
  rpcUrl: string;
  passphrase: string;
  send: boolean;
  fn: string;
  fnArgs: string[];
}): StellarInvocation {
  return buildStellarInvocation({
    args: [
      "contract",
      "invoke",
      "--id",
      p.contract,
      "--rpc-url",
      p.rpcUrl,
      "--network-passphrase",
      p.passphrase,
      p.send ? "--send=yes" : "--send=no",
      "--",
      p.fn,
      ...p.fnArgs,
    ],
    sourceAccount: p.sourceAccount,
    signWithKey: p.send ? process.env.STELLAR_OWNER2_SECRET : undefined,
  });
}

/** Read inbound_payload_hash on Stellar EndpointV2. Returns 32-byte hex or null. */
function readInboundPayloadHash(p: {
  secret: string;
  deployment: Deployment;
  rpcUrl: string;
  senderHex: string;
  nonce: number;
}): string | null {
  const stellar = p.deployment.stellar;
  const result = runStellar(
    invokeArgs({
      contract: stellar.endpointV2,
      sourceAccount: p.secret,
      rpcUrl: p.rpcUrl,
      passphrase: stellar.networkPassphrase,
      send: false,
      fn: "inbound_payload_hash",
      fnArgs: [
        "--receiver",
        stellar.settlement,
        "--src_eid",
        String(p.deployment.arbitrumSepolia.eid),
        "--sender",
        p.senderHex,
        "--nonce",
        String(p.nonce),
      ],
    }),
  );
  if (result.status !== 0) {
    throw new Error(`EndpointV2 inbound_payload_hash call failed: ${tailLines(result.output)}`);
  }
  const raw = result.output.trim().replace(/^["']|["']$/g, "").trim();
  if (raw === "" || raw === "null") return null;
  return hex32(raw);
}

/** Scan DVN proof hash: every DVN proof in the Scan response must agree. */
function scanProofHash(message: ScanMessage): string | null {
  const dvns = message.verification?.dvn?.dvns ?? {};
  const hashes = Object.values(dvns)
    .map((dvn) => hex32(dvn.proof?.payloadHash))
    .filter((hash): hash is string => hash !== null);
  if (hashes.length === 0) return null;
  const first = hashes[0] as string;
  for (const hash of hashes) {
    if (hash !== first) throw new Error("LayerZero Scan returned different DVN proof hashes for this message.");
  }
  return first;
}

async function fetchJson<T>(url: string, timeoutMs = 30_000): Promise<{ status: number; body: T }> {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  const body = (await response.json().catch(() => ({}))) as T;
  return { status: response.status, body };
}

async function fetchHorizonTx(horizonUrl: string, txHash: string): Promise<HorizonTx | null> {
  try {
    const { status, body } = await fetchJson<HorizonTx>(`${horizonUrl}/transactions/${txHash}`, 20_000);
    return status === 200 ? body : null;
  } catch {
    return null;
  }
}

function formatXlm(stroops: string | number | undefined): string | null {
  if (stroops === undefined) return null;
  const value = BigInt(String(stroops));
  const whole = value / 10_000_000n;
  const frac = (value % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

function appendEvidence(line: string): void {
  const current = existsSync(evidencePath) ? readFileSync(evidencePath, "utf8") : "";
  writeFileSync(evidencePath, `${current.replace(/\s+$/, "")}\n${line}\n`);
}

async function deliverMessage(p: {
  message: ScanMessage;
  deployment: Deployment;
  txHash: string | null;
  secret: string;
  owner: string;
  rpcUrl: string;
  horizonUrl: string;
  dryRun: boolean;
  force: boolean;
  noRecord: boolean;
}): Promise<void> {
  const { message, deployment, secret, owner, rpcUrl, horizonUrl } = p;
  const arb = deployment.arbitrumSepolia;
  const stellar = deployment.stellar;
  const txHash = optionalTx(message.source?.tx?.txHash) ?? p.txHash;

  const guidHex = hex32(message.guid);
  const nonce = Number(message.pathway?.nonce);
  const statusName = message.status?.name ?? "UNKNOWN";
  console.log(
    `Message GUID 0x${guidHex ?? "?"} nonce ${Number.isFinite(nonce) ? nonce : "?"} status ${statusName}: ${short(String(message.guid ?? ""), 14, 8)}`,
  );

  const delivered = statusName === "DELIVERED" || message.destination?.status === "SUCCEEDED";
  if (delivered) {
    const destTx = message.destination?.tx?.txHash ?? "";
    console.log(
      `[OK] Already delivered${destTx ? `: https://stellar.expert/explorer/testnet/tx/${destTx}` : ""}`,
    );
    if (!p.force) return;
    console.log("     --force: re-checking this message; it will not be sent a second time.");
  }

  // 1. Origin checks.
  if (!guidHex) throw new Error("LayerZero Scan message has no valid GUID.");
  if (!Number.isInteger(nonce) || nonce < 0) throw new Error("LayerZero Scan message has no valid nonce.");
  const senderHex = paddedHex32(message.pathway?.sender?.address);
  if (!senderHex) throw new Error("LayerZero Scan message has no valid source sender.");
  const expectedSender = paddedHex32(arb.router);
  if (senderHex !== expectedSender) {
    throw new Error(`Origin sender 0x${senderHex} is not PassportRouter ${arb.router}. This is not a Passport 402 payment message.`);
  }
  const receiverHex = paddedHex32(message.pathway?.receiver?.address);
  const expectedReceiver = hex32(stellar.settlementPeerBytes32);
  if (receiverHex && expectedReceiver && receiverHex !== expectedReceiver) {
    throw new Error(`Origin receiver 0x${receiverHex} is not the settlement peer 0x${expectedReceiver}.`);
  }

  // 2. Decode the message with the shared SDK codec.
  const payload = message.source?.tx?.payload;
  if (typeof payload !== "string" || !/^0x[0-9a-fA-F]+$/.test(payload)) {
    throw new Error("LayerZero Scan message has no payload hex.");
  }
  const decoded = decodeMessage(payload);
  console.log(`     invoice ${decoded.invoiceId}`);
  console.log(
    `     seller ${decoded.seller}${decoded.seller === stellar.seller ? " (deployment seller)" : " (not the deployment seller)"}, amount ${decoded.amount6.toString()} (6 dp)`,
  );

  // 3. Compare the Scan DVN proof hash with EndpointV2 on-chain state.
  const proofHash = scanProofHash(message);
  if (!proofHash) {
    throw new Error(
      "LayerZero Scan has no DVN proof hash yet: the message is not verified. Wait for the DVN and run this command again.",
    );
  }
  const onchainHash = readInboundPayloadHash({ secret, deployment, rpcUrl, senderHex, nonce });
  if (!onchainHash) {
    throw new Error(
      `EndpointV2 has no stored payload hash for nonce ${nonce}. The message is not verified yet, was already delivered, or has a different origin. Not sending.`,
    );
  }
  if (onchainHash !== proofHash) {
    throw new Error(
      `Payload hash mismatch: EndpointV2 has 0x${onchainHash}, LayerZero Scan proof has 0x${proofHash}. Not sending.`,
    );
  }
  console.log(`[OK] Payload hash verified: 0x${onchainHash} matches EndpointV2 inbound_payload_hash (nonce ${nonce})`);

  if (p.dryRun) {
    console.log("[dry-run] Message is verified and deliverable. Not sending.");
    return;
  }

  // 4. Simulate lz_receive as the settlement owner, then send it.
  const origin = JSON.stringify({ src_eid: arb.eid, sender: senderHex, nonce });
  const lzArgs = [
    "--executor",
    owner,
    "--origin",
    origin,
    "--guid",
    guidHex,
    "--message",
    payload.replace(/^0x/i, ""),
    "--extra_data",
    "00",
    "--value",
    "0",
  ];
  const base = {
    contract: stellar.settlement,
    sourceAccount: secret,
    rpcUrl,
    passphrase: stellar.networkPassphrase,
    fn: "lz_receive",
    fnArgs: lzArgs,
  };

  console.log(`     Simulating lz_receive from the owner ${owner}...`);
  const simulation = runStellar(invokeArgs({ ...base, send: false }));
  if (simulation.status !== 0) {
    throw new Error(`lz_receive simulation failed; nothing was sent. ${tailLines(simulation.output)}`);
  }

  console.log("     Sending lz_receive...");
  const sent = runStellar(invokeArgs({ ...base, send: true }));
  if (sent.status !== 0) {
    throw new Error(`lz_receive send failed: ${tailLines(sent.output)}`);
  }
  let stellarTx = sent.output.match(/Signing transaction:\s*([0-9a-fA-F]{64})/i)?.[1]?.toLowerCase() ?? null;
  if (!stellarTx) {
    const hashMatch = sent.output.match(/\b([0-9a-fA-F]{64})\b/);
    if (hashMatch?.[1]) stellarTx = hashMatch[1].toLowerCase();
  }

  // 5. Wait for is_paid on Stellar.
  const reader = createStellarReaderFromDeployment(deployment, stellar.seller);
  let paid = false;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      if (await reader.isPaid(decoded.invoiceId)) {
        paid = true;
        break;
      }
    } catch {
      // RPC can lag behind the transaction; try again.
    }
    await sleep(2_000);
  }
  if (!stellarTx) {
    stellarTx = await reader.settlementTx(decoded.invoiceId).catch(() => null);
  }
  if (!stellarTx) {
    throw new Error(
      `lz_receive was sent, but the Stellar transaction hash was not found. Check the settlement contract events for invoice ${decoded.invoiceId}.`,
    );
  }

  const horizon = await fetchHorizonTx(horizonUrl, stellarTx);
  const feeXlm = formatXlm(horizon?.fee_charged);
  console.log(
    `[OK] Delivered: https://stellar.expert/explorer/testnet/tx/${stellarTx}${horizon?.ledger ? ` (ledger ${horizon.ledger})` : ""}${feeXlm ? `, fee ${feeXlm} XLM` : ""}`,
  );
  console.log(
    paid
      ? `     is_paid(${decoded.invoiceId}) is true; seller +${(Number(decoded.amount6) / 1e6).toString()} USDC`
      : "     Transaction sent, but is_paid is not visible yet. Check the receipt or LayerZero Scan in a few seconds.",
  );

  if (!p.noRecord) {
    const date = new Date().toISOString().slice(0, 10);
    const feeText = feeXlm ? `, fee ${feeXlm} XLM` : "";
    const ledgerText = horizon?.ledger ? `, ledger ${horizon.ledger}` : "";
    const sourceText = txHash ? `from Arb tx https://sepolia.arbiscan.io/tx/${txHash}` : "from an unknown Arb tx";
    const line =
      `- ${date} - retry-lz delivered stuck invoice \`${decoded.invoiceId}\` ${sourceText} ` +
      `(GUID 0x${guidHex}, nonce ${nonce}): LayerZero Scan proof hash 0x${proofHash} matched EndpointV2 \`inbound_payload_hash\`; ` +
      `the Stellar owner \`${owner}\` called \`lz_receive\` directly on PassportSettlement (executor = owner, extra_data 0x00, value 0). ` +
      `Stellar tx https://stellar.expert/explorer/testnet/tx/${stellarTx}${ledgerText}${feeText}. is_paid: ${paid ? "true" : "not visible yet"}.`;
    appendEvidence(line);
    console.log("     Evidence line appended to docs/evidence.md.");
  }
}

const USAGE =
  "Usage: npm run retry-lz -- --invoice <invoiceId> [--dry-run] [--force] [--no-record]\n" +
  "       npm run retry-lz -- --tx <arbitrumTxHash> [--dry-run] [--force] [--no-record]\n" +
  "Reads the LayerZero message (Scan by GUID/tx), checks the EndpointV2 payload hash and calls lz_receive from the settlement owner.";

async function main(): Promise<void> {
  loadEnv();
  const invoiceArg = argValue("--invoice");
  const txArg = argValue("--tx") ?? (invoiceArg ? undefined : positionalTx());
  if (!txArg && !invoiceArg) throw new Error(USAGE);
  if (txArg && invoiceArg) throw new Error("Use --tx or --invoice, not both.");

  const dryRun = hasFlag("--dry-run");
  const force = hasFlag("--force");
  const noRecord = hasFlag("--no-record");

  const deployment = loadDeployment();
  if (deployment.network !== "testnet") {
    throw new Error(`deployment.network is ${String(deployment.network)}; this script is testnet only.`);
  }
  const arb = deployment.arbitrumSepolia;
  const stellar = deployment.stellar;
  const secret = requireEnv("STELLAR_DEPLOY_SECRET");
  let owner: string;
  try {
    owner = Keypair.fromSecret(secret).publicKey();
  } catch {
    throw new Error("STELLAR_DEPLOY_SECRET is not a valid Stellar secret key.");
  }
  const rpcUrl = process.env.STELLAR_RPC_URL || stellar.rpcUrl;
  const horizonUrl = (argValue("--horizon-url") || process.env.HORIZON_URL || DEFAULT_HORIZON_URL).replace(/\/+$/, "");
  const scanApi = (argValue("--scan-api") || argValue("--scan-url") || process.env.LZ_SCAN_API_URL || DEFAULT_SCAN_API)
    .replace(/\/+$/, "")
    .replace(/\/(tx|guid)$/, "");

  // Target: --tx <hash> or --invoice <id> (lzGuid / baseTx from the local seller DB).
  let txHash: string | null = null;
  let scanPath: string;
  let targetLabel: string;
  if (txArg) {
    txHash = normalizeTxHash(txArg);
    scanPath = `tx/${txHash}`;
    targetLabel = `Arb tx ${txHash}`;
  } else {
    const invoiceId = normalizeInvoiceId(invoiceArg as string);
    const row = await findLocalInvoice(invoiceId);
    if (!row) {
      throw new Error(
        `Invoice ${invoiceId} is not in the local seller DB (${localDbPath()}). Pass --tx <arbitrumTxHash> instead, or run with DATA_DIR pointing at that seller DB.`,
      );
    }
    const guid = hex32(row.lzGuid);
    if (guid) {
      scanPath = `guid/0x${guid}`;
      targetLabel = `invoice ${invoiceId} (GUID 0x${guid})`;
    } else {
      txHash = optionalTx(row.baseTx);
      if (!txHash) {
        throw new Error(
          `Invoice ${invoiceId} has no lzGuid or baseTx in the local seller DB yet. Pass --tx <arbitrumTxHash> instead.`,
        );
      }
      scanPath = `tx/${txHash}`;
      targetLabel = `invoice ${invoiceId} (Arb tx ${txHash})`;
    }
  }

  console.log(`retry-lz: ${targetLabel}`);
  console.log(`          LayerZero Scan ${scanApi}/${scanPath}`);
  console.log(`          settlement ${stellar.settlement} (owner ${owner})${dryRun ? " [dry-run]" : ""}`);
  console.log("");

  const { status, body } = await fetchJson<{ data?: ScanMessage[] }>(`${scanApi}/${scanPath}`);
  if (status === 404) {
    throw new Error(
      `LayerZero Scan has no message for ${targetLabel}. Wait for the DVN to verify the payment, then run this command again.`,
    );
  }
  if (status !== 200) throw new Error(`LayerZero Scan request failed (HTTP ${status}).`);
  const all = body.data ?? [];
  const messages = all.filter(
    (item) => Number(item.pathway?.srcEid) === arb.eid && Number(item.pathway?.dstEid) === stellar.eid,
  );
  if (messages.length === 0) {
    const seen = all
      .map((item) => `${String(item.pathway?.srcEid)}->${String(item.pathway?.dstEid)}`)
      .join(", ");
    throw new Error(
      `LayerZero Scan returned no message from EID ${arb.eid} to EID ${stellar.eid} for this transaction (found: ${seen || "none"}).`,
    );
  }

  let failed = false;
  for (const message of messages) {
    try {
      await deliverMessage({
        message,
        deployment,
        txHash,
        secret,
        owner,
        rpcUrl,
        horizonUrl,
        dryRun,
        force,
        noRecord,
      });
    } catch (error) {
      failed = true;
      console.error(`[FAIL] ${redactSecrets(errorText(error))}`);
    }
  }
  if (failed) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(redactSecrets(errorText(error)));
  process.exit(1);
});
