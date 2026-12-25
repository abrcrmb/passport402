/**
 * Passport 402 doctor: testnet health checks.
 *
 * Local mode (default): reads deployments/testnet.json and the .env file, then checks
 *   - deployment fields and LayerZero EID registry entries (40231 / 40600)
 *   - Arbitrum Sepolia RPC, router peer, ETH float, USDC collected
 *   - Stellar testnet RPC, settlement config / peer, vault USDC
 *   - demo agent funds (DEMO_AGENT_PRIVATE_KEY)
 *   - local SQLite write/read
 *   - in-process x402 seller self-test (402 challenge -> 202 unpaid proof -> 402 unknown proof)
 *
 * Remote mode: `npm run doctor -- --remote https://passport402.up.railway.app`
 *   - deployment fields, hosted /api/health and a live 402 challenge on the premium API
 *
 * Thresholds (AGENTS.md fixed numbers): router float fails below 0.005 ETH, warns below
 * 0.01 ETH; vault fails below 5 USDC, warns below 10 USDC.
 *
 * Testnet only. Never prints a secret. Exits 1 when any check fails.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  DEFAULT_ARBITRUM_RPC_URL,
  createEvmPublicClient,
  readEthFloat,
  readStellarPeer,
  readUsdcBalance,
  readUsdcCollected,
} from "../packages/sdk/src/evm.ts";
import {
  PAYMENT_REQUIRED_HEADER,
  PAYMENT_SIGNATURE_HEADER,
  createProof,
  decodePaymentRequired,
  encodeProof,
} from "../packages/sdk/src/challenge.ts";
import { createMemoryInvoiceStore, openInvoiceDb } from "../packages/sdk/src/db.ts";
import { loadDeployment } from "../packages/sdk/src/deployment.ts";
import { createStellarReaderFromDeployment } from "../packages/sdk/src/stellar.ts";
import { withPassport } from "../packages/sdk/src/seller.ts";
import type { Deployment, Hex, PassportChainReader } from "../packages/sdk/src/types.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const FLOAT_MIN_WEI = 5_000_000_000_000_000n; // 0.005 ETH: below this a pay() can fail
const FLOAT_TARGET_WEI = 10_000_000_000_000_000n; // 0.01 ETH: top-up target
const VAULT_MIN7 = 50_000_000n; // 5 USDC: below this a pay() can fail
const VAULT_TARGET7 = 100_000_000n; // 10 USDC: demo target
const PRICE6 = 250_000n; // 0.25 USDC at 6 dp
const USDC_SCALE = 10_000_000n; // 7 dp Stellar USDC
const RETRY_EXECUTOR_WARN_STROOPS = 50_000_000n; // 5 XLM: retry executor balance warning

type Status = "OK" | "WARN" | "FAIL";

interface Result {
  status: Status;
  label: string;
  detail: string;
}

const results: Result[] = [];

function record(status: Status, label: string, detail: string): void {
  results.push({ status, label, detail });
  console.log(`[${status}] ${label}: ${detail}`);
}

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

function redactSecrets(text: string): string {
  let out = text;
  for (const name of [
    "DEPLOYER_PRIVATE_KEY",
    "STELLAR_DEPLOY_SECRET",
    "DEMO_AGENT_PRIVATE_KEY",
    "OPERATOR_STELLAR_SECRET",
    "STELLAR_RETRY_SECRET",
    "OPERATOR_TOKEN",
  ]) {
    const value = process.env[name];
    if (value) out = out.split(value).join("<redacted>");
  }
  return out;
}

function trim(value: bigint, decimals: number, places: number): string {
  const text = formatUnits(value, decimals);
  if (!text.includes(".")) return text;
  const [whole, frac] = text.split(".");
  const kept = (frac ?? "").slice(0, places).replace(/0+$/, "");
  return kept ? `${whole}.${kept}` : (whole ?? "0");
}

function normalizeHex(value: string): string {
  return value.toLowerCase().replaceAll("0x", "");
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

/** Check deployment shape and cross-field consistency. Returns null on success. */
function validateDeployment(deployment: Deployment): string | null {
  const arb = deployment.arbitrumSepolia;
  const stellar = deployment.stellar;
  const problems: string[] = [];
  if (deployment.network !== "testnet") problems.push(`network is ${String(deployment.network)}, expected testnet`);
  if (arb.chainId !== 421614) problems.push(`arbitrumSepolia.chainId is ${arb.chainId}, expected 421614`);
  if (arb.eid !== 40231) problems.push(`arbitrumSepolia.eid is ${arb.eid}, expected 40231`);
  if (stellar.eid !== 40600) problems.push(`stellar.eid is ${stellar.eid}, expected 40600`);
  if (!/^0x[0-9a-fA-F]{40}$/.test(arb.router)) problems.push("arbitrumSepolia.router is not an EVM address");
  if (!/^0x[0-9a-fA-F]{40}$/.test(arb.endpointV2)) problems.push("arbitrumSepolia.endpointV2 is not an EVM address");
  if (!/^[A-Z2-7]{56}$/.test(stellar.settlement)) problems.push("stellar.settlement is not a contract StrKey");
  if (!/^[A-Z2-7]{56}$/.test(stellar.endpointV2)) problems.push("stellar.endpointV2 is not a contract StrKey");
  if (!/^[A-Z2-7]{56}$/.test(stellar.usdcSac)) problems.push("stellar.usdcSac is not a contract StrKey");
  if (!/^G[A-Z2-7]{55}$/.test(stellar.seller)) problems.push("stellar.seller is not an account StrKey");
  if (!/^0x[0-9a-fA-F]+$/.test(arb.optionsHex) || arb.optionsHex.length < 10) problems.push("arbitrumSepolia.optionsHex is empty");
  if (!deployment.resolvedAt) problems.push("resolvedAt is empty");
  if (deployment.demo?.price6 !== PRICE6.toString()) problems.push(`demo.price6 is ${deployment.demo?.price6}, expected ${PRICE6.toString()}`);
  if (deployment.demo?.price7 !== (PRICE6 * 10n).toString()) problems.push(`demo.price7 is ${deployment.demo?.price7}, expected ${(PRICE6 * 10n).toString()}`);
  if (normalizeHex(stellar.settlementPeerBytes32) === "" || /^0+$/.test(normalizeHex(stellar.settlementPeerBytes32))) {
    problems.push("stellar.settlementPeerBytes32 is zero");
  }
  const expectedEvmPeer = `0x${"0".repeat(24)}${arb.router.slice(2).toLowerCase()}`;
  if (normalizeHex(stellar.evmRouterPeerBytes32) !== normalizeHex(expectedEvmPeer)) {
    problems.push("stellar.evmRouterPeerBytes32 does not match the router address");
  }
  return problems.length > 0 ? problems.join("; ") : null;
}

function reportDeployment(deployment: Deployment): boolean {
  const problem = validateDeployment(deployment);
  if (problem) {
    record("FAIL", "deployment file", problem);
    return false;
  }
  record(
    "OK",
    "deployment file",
    `testnet, Arbitrum Sepolia chain ${deployment.arbitrumSepolia.chainId} EID ${deployment.arbitrumSepolia.eid}, Stellar EID ${deployment.stellar.eid}, resolved ${deployment.resolvedAt}`,
  );
  return true;
}

async function checkLzRegistry(deployment: Deployment): Promise<void> {
  const arb = deployment.arbitrumSepolia;
  const stellar = deployment.stellar;
  const label = "LayerZero EID registry";
  try {
    const response = await fetch(deployment.lzRegistry, { signal: AbortSignal.timeout(25_000) });
    if (!response.ok) throw new Error(`registry request returned HTTP ${response.status}`);
    const registry = (await response.json()) as Record<string, { chainDetails?: { chainType?: string }; deployments?: { eid?: string | number; version?: number; stage?: string; endpoint?: { address?: string } | null }[] }>;
    const find = (chainKey: string, eid: number) =>
      (registry[chainKey]?.deployments ?? []).find((item) => Number(item.eid) === eid);
    const arbEntry = find("arbsep-testnet", arb.eid);
    const stellarEntry = find("stellar-testnet", stellar.eid);
    if (!arbEntry) throw new Error(`EID ${arb.eid} is not listed under arbsep-testnet`);
    if (!stellarEntry) throw new Error(`EID ${stellar.eid} is not listed under stellar-testnet`);
    if (registry["arbsep-testnet"]?.chainDetails?.chainType !== "evm") {
      throw new Error("arbsep-testnet is not listed as an EVM chain");
    }
    if (registry["stellar-testnet"]?.chainDetails?.chainType !== "stellar") {
      throw new Error("stellar-testnet is not listed as a Stellar chain");
    }
    const endpointNotes: string[] = [];
    const arbPublished = arbEntry.endpoint?.address;
    if (arbPublished) {
      if (arbPublished.toLowerCase() !== arb.endpointV2.toLowerCase()) {
        throw new Error(`Arbitrum EndpointV2 ${arb.endpointV2} does not match registry ${arbPublished}`);
      }
      endpointNotes.push("Arbitrum endpoint matches");
    } else {
      endpointNotes.push("Arbitrum v2 entry has no published endpoint");
    }
    const stellarPublished = stellarEntry.endpoint?.address;
    if (stellarPublished) {
      if (stellarPublished !== stellar.endpointV2) {
        throw new Error(`Stellar EndpointV2 ${stellar.endpointV2} does not match registry ${stellarPublished}`);
      }
      endpointNotes.push("Stellar endpoint matches");
    } else {
      endpointNotes.push("Stellar v2 entry has no published endpoint");
    }
    record(
      "OK",
      label,
      `EIDs ${arb.eid} (arbsep-testnet, v${String(arbEntry.version ?? "?")}) and ${stellar.eid} (stellar-testnet, v${String(stellarEntry.version ?? "?")}) listed; ${endpointNotes.join(", ")}`,
    );
  } catch (error) {
    record("FAIL", label, errorText(error));
  }
}

async function checkChallenge(header: string | null, deployment: Deployment, source: string): Promise<{ status: Status; detail: string }> {
  if (!header) return { status: "FAIL", detail: `${source} 402 response has no ${PAYMENT_REQUIRED_HEADER} header` };
  const challenge = decodePaymentRequired(header);
  const accept = challenge.accepts.find((item) => item.scheme === "passport");
  if (!accept) return { status: "FAIL", detail: `${source} challenge has no passport payment option` };
  const arb = deployment.arbitrumSepolia;
  const problems: string[] = [];
  if (accept.network !== `eip155:${arb.chainId}`) problems.push(`network is ${accept.network}, expected eip155:${arb.chainId}`);
  if (BigInt(accept.amount) !== PRICE6) problems.push(`amount is ${accept.amount}, expected ${PRICE6.toString()}`);
  if (accept.asset.toLowerCase() !== arb.usdc.toLowerCase()) problems.push("asset is not Arbitrum Sepolia USDC");
  if (accept.payTo.toLowerCase() !== arb.router.toLowerCase()) problems.push("payTo is not PassportRouter");
  if (accept.extra.stellarSeller !== deployment.stellar.seller) problems.push("stellarSeller is not the deployment seller");
  if (!/^0x[0-9a-fA-F]{64}$/.test(accept.extra.invoiceId) || /^0x0+$/.test(accept.extra.invoiceId)) {
    problems.push("extra.invoiceId is not a non-zero 32-byte hex id");
  }
  if (problems.length > 0) return { status: "FAIL", detail: problems.join("; ") };
  return {
    status: "OK",
    detail: `passport scheme, ${trim(BigInt(accept.amount), 6, 2)} USDC on eip155:${arb.chainId}, payTo router, seller ${accept.extra.stellarSeller.slice(0, 6)}..., invoice ${accept.extra.invoiceId.slice(0, 10)}...`,
  };
}

async function remoteDoctor(baseUrl: string): Promise<void> {
  const deployment = loadDeployment();
  if (!reportDeployment(deployment)) return;
  const arb = deployment.arbitrumSepolia;
  const stellar = deployment.stellar;
  const base = baseUrl.replace(/\/+$/, "");

  try {
    const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(30_000) });
    const health = (await response.json()) as {
      ok?: boolean;
      router?: string;
      settlement?: string;
      seller?: string;
      ethFloatWei?: string;
      usdcCollected6?: string;
      vault7?: string;
      peersOk?: boolean;
      agent?: { configured?: boolean; address?: string | null; usdc6?: string; ethWei?: string };
      retryExecutor?: {
        configured?: boolean;
        address?: string | null;
        xlmStroops?: string;
        xlm?: string;
        low?: boolean;
        error?: string | null;
      };
      retryGuard?: {
        ok?: boolean;
        configured?: boolean;
        reason?: string | null;
        message?: string | null;
        maxFeeXlm?: string;
        reserveXlm?: string;
        dailySpendXlm?: string;
        spentXlm?: string;
        remainingSpendXlm?: string;
        attempts?: number;
        dailyMaxAttempts?: number;
        day?: string;
      };
      backgroundRetry?: {
        enabled?: boolean;
        configured?: boolean;
        intervalMs?: number;
        lastSweep?: {
          atIso?: string;
          ran?: boolean;
          skipped?: string | null;
          attempted?: number;
          served?: number;
          message?: string | null;
        } | null;
      };
      checks?: Record<string, boolean>;
      errors?: string[];
    };
    if (response.status !== 200 || health.ok !== true) {
      record("FAIL", "hosted health", `HTTP ${response.status}, ok=${String(health.ok)}, errors=${(health.errors ?? []).join(" | ") || "none"}`);
    } else {
      record("OK", "hosted health", `${base}/api/health ok, peers ${String(health.peersOk)}, agent configured ${String(health.agent?.configured)}`);
    }
    const mismatch: string[] = [];
    if ((health.router ?? "").toLowerCase() !== arb.router.toLowerCase()) mismatch.push("router");
    if (health.settlement !== stellar.settlement) mismatch.push("settlement");
    if (health.seller !== stellar.seller) mismatch.push("seller");
    record(
      mismatch.length === 0 ? "OK" : "FAIL",
      "hosted deployment match",
      mismatch.length === 0 ? "router, settlement and seller match deployments/testnet.json" : `hosted server uses a different ${mismatch.join(", ")}`,
    );

    const checks = health.checks ?? {};
    record(
      checks.ethFloatOk && checks.vaultOk && checks.peersOk && checks.agentFundsOk ? "OK" : "FAIL",
      "hosted health checks",
      `ethFloatOk=${String(checks.ethFloatOk)}, vaultOk=${String(checks.vaultOk)}, peersOk=${String(checks.peersOk)}, agentFundsOk=${String(checks.agentFundsOk)}`,
    );

    const floatWei = BigInt(health.ethFloatWei ?? "0");
    record(
      floatWei < FLOAT_MIN_WEI ? "FAIL" : floatWei < FLOAT_TARGET_WEI ? "WARN" : "OK",
      "hosted router float",
      `${trim(floatWei, 18, 6)} ETH (fail < 0.005, target 0.01); usdcCollected ${trim(BigInt(health.usdcCollected6 ?? "0"), 6, 2)} USDC`,
    );
    const vault7 = BigInt(health.vault7 ?? "0");
    record(
      vault7 < VAULT_MIN7 ? "FAIL" : vault7 < VAULT_TARGET7 ? "WARN" : "OK",
      "hosted vault",
      `${trim(vault7, 7, 2)} USDC (fail < 5, target 10)${vault7 < VAULT_TARGET7 ? "; run npm run fund to top up" : ""}`,
    );
    const agentUsdc = BigInt(health.agent?.usdc6 ?? "0");
    const agentEth = BigInt(health.agent?.ethWei ?? "0");
    record(
      health.agent?.configured && agentUsdc >= PRICE6 && agentEth > 0n ? "OK" : "FAIL",
      "hosted demo agent",
      `${health.agent?.address ?? "not configured"}: ${trim(agentUsdc, 6, 2)} USDC (needs 0.25), ${trim(agentEth, 18, 6)} ETH (needs > 0)`,
    );
    const executor = health.retryExecutor;
    if (!executor || !executor.configured) {
      record(
        "WARN",
        "hosted retry executor",
        executor?.error ?? "STELLAR_RETRY_SECRET is not set; server retry is off (manual retry-lz still works)",
      );
    } else if (executor.error) {
      record(
        "WARN",
        "hosted retry executor",
        `${executor.address ?? "unknown"}: balance read failed: ${executor.error}`,
      );
    } else {
      const xlmStroops = BigInt(executor.xlmStroops ?? "0");
      record(
        xlmStroops < RETRY_EXECUTOR_WARN_STROOPS ? "WARN" : "OK",
        "hosted retry executor",
        `${executor.address ?? "unknown"}: ${trim(xlmStroops, 7, 3)} XLM (warn < 5); pays lz_receive retries from a limited account${xlmStroops < RETRY_EXECUTOR_WARN_STROOPS ? "; top up the executor with XLM" : ""}`,
      );
    }
    const guard = health.retryGuard;
    if (!guard) {
      record("WARN", "hosted retry spend guard", "health has no retryGuard field (older deployment)");
    } else if (!guard.configured) {
      record(
        "WARN",
        "hosted retry spend guard",
        guard.message ?? "retry executor is not configured; server retry is off",
      );
    } else if (!guard.ok) {
      record(
        "WARN",
        "hosted retry spend guard",
        guard.message ?? `guard blocked the next retry (${guard.reason ?? "unknown"})`,
      );
    } else {
      record(
        "OK",
        "hosted retry spend guard",
        `max fee ${guard.maxFeeXlm} XLM, reserve ${guard.reserveXlm} XLM, daily ${guard.spentXlm}/${guard.dailySpendXlm} XLM and ${guard.attempts}/${guard.dailyMaxAttempts} attempts (${guard.day} UTC), ${guard.remainingSpendXlm} XLM left`,
      );
    }

    const bg = health.backgroundRetry;
    if (!bg) {
      record("WARN", "hosted background retry", "health has no backgroundRetry field (older deployment)");
    } else if (!bg.enabled) {
      record("WARN", "hosted background retry", "disabled (BACKGROUND_RETRY=0)");
    } else if (!bg.configured) {
      record("WARN", "hosted background retry", "STELLAR_RETRY_SECRET is not set; sweep is idle");
    } else {
      const sweep = bg.lastSweep;
      record(
        sweep && sweep.ran === false && sweep.skipped === "budget" ? "WARN" : "OK",
        "hosted background retry",
        `every ${Math.round((bg.intervalMs ?? 0) / 1000)} s; ${
          sweep
            ? `last sweep ${sweep.atIso ?? "?"}: ${
                sweep.ran
                  ? `${sweep.attempted ?? 0} attempted, ${sweep.served ?? 0} served`
                  : `skipped (${sweep.skipped ?? "unknown"})`
              }${sweep.message ? ` (${sweep.message})` : ""}`
            : "no sweep recorded yet"
        }`,
      );
    }
  } catch (error) {
    record("FAIL", "hosted health", errorText(error));
  }

  try {
    const response = await fetch(`${base}/api/premium/asset-report`, {
      signal: AbortSignal.timeout(30_000),
      redirect: "manual",
    });
    const challenge = await checkChallenge(response.headers.get(PAYMENT_REQUIRED_HEADER), deployment, "premium API");
    if (response.status !== 402) {
      record("FAIL", "hosted 402 challenge", `premium API returned HTTP ${response.status}, expected 402`);
    } else {
      record(challenge.status, "hosted 402 challenge", challenge.detail);
    }
  } catch (error) {
    record("FAIL", "hosted 402 challenge", errorText(error));
  }
}

async function localDoctor(): Promise<void> {
  const deployment = loadDeployment();
  if (!reportDeployment(deployment)) return;
  const arb = deployment.arbitrumSepolia;
  const stellar = deployment.stellar;
  const arbRpcUrl = process.env.ARBITRUM_RPC_URL || DEFAULT_ARBITRUM_RPC_URL;

  await checkLzRegistry(deployment);

  // Arbitrum RPC + router.
  let publicClient: ReturnType<typeof createEvmPublicClient> | null = null;
  try {
    publicClient = createEvmPublicClient(arbRpcUrl);
    const chainId = await publicClient.getChainId();
    if (chainId !== arb.chainId) throw new Error(`RPC chain id is ${chainId}, expected ${arb.chainId}`);
    record("OK", "Arbitrum RPC", `chain id ${chainId} at ${arbRpcUrl}`);
  } catch (error) {
    record("FAIL", "Arbitrum RPC", errorText(error));
  }

  try {
    const peer = await readStellarPeer(arb.router, arbRpcUrl);
    if (normalizeHex(peer) === "" || /^0+$/.test(normalizeHex(peer))) {
      record("FAIL", "router stellar peer", "stellarPeer() is zero; run npm run set-peers");
    } else if (normalizeHex(peer) !== normalizeHex(stellar.settlementPeerBytes32)) {
      record("FAIL", "router stellar peer", `${peer} does not match deployments stellar.settlementPeerBytes32`);
    } else {
      record("OK", "router stellar peer", `router -> settlement ${stellar.settlement.slice(0, 8)}... (EID ${stellar.eid})`);
    }
  } catch (error) {
    record("FAIL", "router stellar peer", errorText(error));
  }

  try {
    const [ethFloat, collected] = await Promise.all([
      readEthFloat(arb.router, arbRpcUrl),
      readUsdcCollected(arb.router, arbRpcUrl),
    ]);
    const status: Status = ethFloat < FLOAT_MIN_WEI ? "FAIL" : ethFloat < FLOAT_TARGET_WEI ? "WARN" : "OK";
    const advice = status === "FAIL" ? "; pay() can fail: run npm run fund" : status === "WARN" ? "; run npm run fund to top up to 0.01 ETH" : "";
    record(
      status,
      "router float",
      `${trim(ethFloat, 18, 6)} ETH (fail < 0.005, target 0.01); usdcCollected ${trim(collected, 6, 2)} USDC${advice}`,
    );
  } catch (error) {
    record("FAIL", "router float", errorText(error));
  }

  // Stellar RPC + settlement config + vault.
  const stellarRpcUrl = process.env.STELLAR_RPC_URL || stellar.rpcUrl;
  try {
    const response = await fetch(stellarRpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLatestLedger" }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!response.ok) throw new Error(`RPC returned HTTP ${response.status}`);
    const payload = (await response.json()) as { result?: { sequence?: number }; error?: { message?: string } };
    const sequence = payload.result?.sequence;
    if (typeof sequence !== "number") {
      throw new Error(`getLatestLedger failed: ${payload.error?.message ?? "no result.sequence"}`);
    }
    record("OK", "Stellar RPC", `latest ledger ${sequence} at ${stellarRpcUrl}`);
  } catch (error) {
    record("FAIL", "Stellar RPC", errorText(error));
  }

  const reader = createStellarReaderFromDeployment(deployment, stellar.seller);
  try {
    const config = await reader.readConfig();
    const problems: string[] = [];
    if (config.usdc !== stellar.usdcSac) problems.push(`usdc is ${config.usdc}, expected ${stellar.usdcSac}`);
    if (config.evmEid !== arb.eid) problems.push(`evm_eid is ${config.evmEid}, expected ${arb.eid}`);
    if (normalizeHex(config.evmRouter) !== normalizeHex(stellar.evmRouterPeerBytes32)) {
      problems.push(`evm_router is ${config.evmRouter}, expected ${stellar.evmRouterPeerBytes32}`);
    }
    const expectedRouter = `0x${"0".repeat(24)}${arb.router.slice(2).toLowerCase()}`;
    if (normalizeHex(config.evmRouter) !== normalizeHex(expectedRouter)) {
      problems.push(`evm_router does not point to router ${arb.router}`);
    }
    if (problems.length > 0) {
      record("FAIL", "settlement config", problems.join("; "));
    } else {
      record(
        "OK",
        "settlement config",
        `usdc ${config.usdc.slice(0, 8)}..., evm_eid ${config.evmEid}, evm_router ${arb.router}, owner ${config.owner.slice(0, 8)}...`,
      );
    }
  } catch (error) {
    record("FAIL", "settlement config", errorText(error));
  }

  try {
    const vault = await reader.vaultBalance();
    const status: Status = vault < VAULT_MIN7 ? "FAIL" : vault < VAULT_TARGET7 ? "WARN" : "OK";
    const advice = status === "FAIL" ? "; pay() can fail: run npm run fund" : status === "WARN" ? "; run npm run fund to top up to 10 USDC" : "";
    record(status, "settlement vault", `${trim(vault, 7, 2)} USDC (fail < 5, target 10)${advice}`);
  } catch (error) {
    record("FAIL", "settlement vault", errorText(error));
  }

  // Demo agent funds.
  try {
    const key = process.env.DEMO_AGENT_PRIVATE_KEY;
    if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) {
      throw new Error("DEMO_AGENT_PRIVATE_KEY is not set as a 0x-prefixed 32-byte testnet key");
    }
    const account = privateKeyToAccount(key as Hex);
    const client = publicClient ?? createEvmPublicClient(arbRpcUrl);
    const [usdc6, ethWei] = await Promise.all([
      readUsdcBalance(arb.usdc, account.address, arbRpcUrl),
      client.getBalance({ address: account.address }),
    ]);
    const problems: string[] = [];
    if (usdc6 < PRICE6) problems.push(`has ${trim(usdc6, 6, 2)} USDC, needs 0.25`);
    if (ethWei === 0n) problems.push("has no ETH for gas");
    record(
      problems.length > 0 ? "FAIL" : "OK",
      "demo agent",
      `${account.address}: ${trim(usdc6, 6, 2)} USDC, ${trim(ethWei, 18, 6)} ETH${problems.length > 0 ? ` (${problems.join("; ")})` : ""}`,
    );
  } catch (error) {
    record("FAIL", "demo agent", errorText(error));
  }

  // SQLite write/read self-test.
  try {
    const dataDir = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(root, "data");
    const dbPath = resolve(dataDir, "passport.db");
    const db = openInvoiceDb(dbPath);
    try {
      const key = "doctor_selftest";
      const value = new Date().toISOString();
      db.kvSet(key, value);
      const got = db.kvGet(key);
      if (got !== value) throw new Error(`read back ${String(got)}, expected ${value}`);
    } finally {
      db.close();
    }
    record("OK", "SQLite", `write/read ok at ${dbPath}`);
  } catch (error) {
    record("FAIL", "SQLite", errorText(error));
  }

  // In-process x402 seller self-test (no network, no payment).
  try {
    let handlerCalls = 0;
    const chain: PassportChainReader = {
      async isPaid() {
        return false;
      },
      async getPayment() {
        return null;
      },
    };
    const url = "http://doctor.local/api/doctor-selftest";
    const wrapped = withPassport(
      async () => {
        handlerCalls += 1;
        return { status: 200, body: { ok: true } };
      },
      {
        price: "0.25",
        stellarAddress: stellar.seller,
        resource: "/api/doctor-selftest",
        store: createMemoryInvoiceStore(),
        chain,
        deployment,
        publicUrl: "http://doctor.local",
      },
    );

    const first = await wrapped(new Request(url));
    if (first.status !== 402) throw new Error(`free call returned HTTP ${first.status}, expected 402`);
    const challengeHeader = first.headers.get(PAYMENT_REQUIRED_HEADER);
    const challenge = await checkChallenge(challengeHeader, deployment, "seller self-test");
    if (challenge.status !== "OK") throw new Error(challenge.detail);
    const accept = decodePaymentRequired(challengeHeader as string).accepts.find(
      (item) => item.scheme === "passport",
    );
    if (!accept) throw new Error("challenge has no passport option");

    const unpaidProof = encodeProof(createProof({ invoiceId: accept.extra.invoiceId }));
    const pending = await wrapped(
      new Request(url, { headers: { [PAYMENT_SIGNATURE_HEADER]: unpaidProof } }),
    );
    if (pending.status !== 202) {
      throw new Error(`unpaid proof returned HTTP ${pending.status}, expected 202`);
    }
    if (!pending.headers.get("location")) throw new Error("202 response has no Location receipt header");

    const unknownId = `0x${"ab".repeat(32)}`;
    const unknown = await wrapped(
      new Request(url, { headers: { [PAYMENT_SIGNATURE_HEADER]: encodeProof(createProof({ invoiceId: unknownId })) } }),
    );
    if (unknown.status !== 402) {
      throw new Error(`unknown proof returned HTTP ${unknown.status}, expected 402`);
    }
    const reChallenge = await checkChallenge(unknown.headers.get(PAYMENT_REQUIRED_HEADER), deployment, "unknown proof");
    if (reChallenge.status !== "OK") throw new Error(reChallenge.detail);
    if (handlerCalls !== 0) throw new Error("handler ran without a paid invoice");
    record("OK", "x402 self-test", "402 challenge valid -> 202 for unpaid proof -> 402 for unknown proof; handler not called");
  } catch (error) {
    record("FAIL", "x402 self-test", errorText(error));
  }
}

async function main(): Promise<void> {
  loadEnv();
  const remote = argValue("--remote");
  console.log(remote ? `Passport 402 doctor (remote: ${remote})` : "Passport 402 doctor (local)");
  console.log("");
  if (remote) {
    await remoteDoctor(remote);
  } else {
    await localDoctor();
  }
  const ok = results.filter((item) => item.status === "OK").length;
  const warn = results.filter((item) => item.status === "WARN").length;
  const fail = results.filter((item) => item.status === "FAIL").length;
  console.log("");
  console.log(`doctor: ${results.length} checks, ${ok} ok, ${warn} warn, ${fail} fail`);
  if (fail > 0) {
    console.log("doctor FAILED");
    process.exitCode = 1;
  } else {
    console.log(warn > 0 ? "doctor PASSED with warnings" : "doctor PASSED");
  }
}

main().catch((error: unknown) => {
  console.error(redactSecrets(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
