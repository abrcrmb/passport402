/** Server-side health reads for the dashboard, health route and demo pre-checks. */
import { createPublicClient, http } from "viem";
import { arbitrumSepolia } from "viem/chains";
import { privateKeyToAccount, type Account } from "viem/accounts";
import { readEthFloat, readStellarPeer, readUsdcBalance, readUsdcCollected } from "@passport402/sdk/evm";
import { createStellarReaderFromDeployment } from "@passport402/sdk/stellar";
import type { Deployment, Hex, Invoice } from "@passport402/sdk";
import { deployment } from "./deployment";
import { getInvoiceDb } from "./db";
import {
  cooldownRemaining,
  dayStartUtc,
  evaluateDemoGate,
  DEMO_DAILY_RUNS_DEFAULT,
  DEMO_RUN_LOCK_NAME,
} from "./demo-controls";
import { formatUnits, isoTime, unixNow } from "./format";
import { links } from "./links";
import { readBackgroundRetryStatus } from "./background-retry";
import { readMissedFillStatus, type MissedFillStatus } from "./missed-fill-monitor";
import { getRetryBudgetSnapshot, getRetryGuardConfig } from "./retry-guard";
import { createKmsEvmAccount } from "@passport402/sdk/kms";
import { resolveRetryExecutorSigner } from "./retry-executor";
import { readXlmBalance } from "./stellar-balance";
import { readX402FacilitatorHealth, type X402FacilitatorHealthState } from "./x402";
import { maintenanceModeEnabled } from "./env";
import { maintenanceStatus } from "./maintenance";

export interface Health {
  ok: boolean;
  maintenance: boolean;
  maintenanceSince: number | null;
  maintenanceAgeSeconds: number | null;
  network: string;
  router: string;
  settlement: string;
  seller: string;
  ethFloatWei: string;
  ethFloatEth: string;
  usdcCollected6: string;
  vault7: string;
  vaultUsdc: string;
  peersOk: boolean;
  agent: {
    configured: boolean;
    address: string | null;
    usdc6: string;
    ethWei: string;
  };
  retryExecutor: {
    configured: boolean;
    address: string | null;
    xlmStroops: string;
    xlm: string;
    low: boolean;
    error: string | null;
  };
  retryGuard: {
    ok: boolean;
    configured: boolean;
    reason: string | null;
    message: string | null;
    maxFeeXlm: string;
    reserveXlm: string;
    dailySpendXlm: string;
    spentXlm: string;
    remainingSpendXlm: string;
    maxNextFeeXlm: string;
    attempts: number;
    dailyMaxAttempts: number;
    day: string;
  };
  x402Facilitator: X402FacilitatorHealthState;
  missedFillMonitor: MissedFillStatus;
  backgroundRetry: {
    enabled: boolean;
    configured: boolean;
    intervalMs: number;
    windowSeconds: number;
    maxAttempts: number;
    maxPerSweep: number;
    minSpacingSeconds: number;
    lastSweep: {
      atIso: string;
      ran: boolean;
      skipped: string | null;
      scanned: number;
      candidates: number;
      attempted: number;
      served: number;
      message: string | null;
    } | null;
  };
  checks: {
    ethFloatOk: boolean;
    vaultOk: boolean;
    peersOk: boolean;
    agentFundsOk: boolean;
  };
  errors: string[];
}

const ETH_FLOAT_MIN_WEI = 5_000_000_000_000_000n; // 0.005 ETH
const VAULT_WARN7 = 50_000_000n; // 5 USDC
const PRICE6 = 250_000n;
const RETRY_EXECUTOR_WARN_STROOPS = 50_000_000n; // 5 XLM

let deploymentCache: Deployment | null = null;

export function getDeployment(): Deployment {
  if (deploymentCache) return deploymentCache;
  deploymentCache = deployment;
  return deployment;
}

function arbRpcUrl(deployment: Deployment): string {
  return process.env.ARBITRUM_RPC_URL || "https://sepolia-rollup.arbitrum.io/rpc";
}

export interface DemoAgent {
  address: Hex;
  mode: "kms" | "private-key";
  account?: Account;
  privateKey?: Hex;
}

/** Resolve the demo agent signer. KMS takes precedence over the local key. */
export async function getDemoAgent(): Promise<DemoAgent | null> {
  const kmsKeyId = process.env.DEMO_AGENT_KMS_KEY_ID?.trim();
  if (kmsKeyId) {
    const account = await createKmsEvmAccount({ keyId: kmsKeyId });
    return { address: account.address, mode: "kms", account };
  }
  const key = process.env.DEMO_AGENT_PRIVATE_KEY;
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) return null;
  const account = privateKeyToAccount(key as Hex);
  return { address: account.address, mode: "private-key", privateKey: key as Hex };
}

/** Dedicated retry executor public key. Never returns the secret. */
async function readRetryExecutorKey(): Promise<{ address: string | null; error: string | null }> {
  const resolved = await resolveRetryExecutorSigner();
  if (resolved.ok) return { address: resolved.signer.publicKey, error: null };
  if (resolved.reason === "not_configured") return { address: null, error: null };
  return { address: null, error: resolved.message };
}

export async function getHealth(): Promise<Health> {
  const deployment = getDeployment();
  const router = deployment.arbitrumSepolia.router;
  const errors: string[] = [];
  const rpcUrl = arbRpcUrl(deployment);
  const agent = await getDemoAgent().catch((error: unknown) => {
    errors.push(`agent: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  });
  const retryKey = await readRetryExecutorKey();
  const publicClient = createPublicClient({ chain: arbitrumSepolia, transport: http(rpcUrl) });
  const reader = createStellarReaderFromDeployment(deployment, deployment.stellar.seller);

  const [ethFloatRes, collectedRes, vaultRes, peerRes, agentUsdcRes, agentEthRes, retryXlmRes] =
    await Promise.allSettled([
      readEthFloat(router, rpcUrl),
      readUsdcCollected(router, rpcUrl),
      reader.vaultBalance(),
      readStellarPeer(router, rpcUrl),
      agent ? readUsdcBalance(deployment.arbitrumSepolia.usdc, agent.address, rpcUrl) : Promise.resolve(0n),
      agent ? publicClient.getBalance({ address: agent.address }) : Promise.resolve(0n),
      retryKey.address ? readXlmBalance(retryKey.address) : Promise.resolve(0n),
    ]);

  const valueOr = <T>(result: PromiseSettledResult<T>, fallback: T, label: string): T => {
    if (result.status === "fulfilled") return result.value;
    errors.push(`${label}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
    return fallback;
  };

  const ethFloat = valueOr(ethFloatRes, 0n, "ethFloat");
  const collected = valueOr(collectedRes, 0n, "usdcCollected");
  const vault = valueOr(vaultRes, 0n, "vaultBalance");
  const stellarPeer = valueOr(peerRes, "0x" as Hex, "stellarPeer");
  const agentUsdc = valueOr(agentUsdcRes, 0n, "agentUsdc");
  const agentEth = valueOr(agentEthRes, 0n, "agentEth");
  const peersOk = stellarPeer.toLowerCase() === deployment.stellar.settlementPeerBytes32.toLowerCase();
  const ethFloatOk = ethFloat >= ETH_FLOAT_MIN_WEI;
  const vaultOk = vault >= VAULT_WARN7;
  const agentFundsOk = agent !== null && agentUsdc >= PRICE6 && agentEth > 0n;
  let retryXlm = 0n;
  let retryError = retryKey.error;
  if (retryKey.address) {
    if (retryXlmRes.status === "fulfilled") {
      retryXlm = retryXlmRes.value;
    } else {
      retryError = retryXlmRes.reason instanceof Error ? retryXlmRes.reason.message : String(retryXlmRes.reason);
    }
  }
  const retryLow =
    retryKey.address !== null && retryError === null && retryXlm < RETRY_EXECUTOR_WARN_STROOPS;

  let retryGuardSnapshot: Awaited<ReturnType<typeof getRetryBudgetSnapshot>> | null = null;
  try {
    retryGuardSnapshot = await getRetryBudgetSnapshot({
      executorAddress: retryKey.address,
      ...(retryKey.address && retryError === null ? { balanceStroops: retryXlm } : {}),
    });
  } catch (error) {
    errors.push(`retryGuard: ${error instanceof Error ? error.message : String(error)}`);
  }
  const guardConfig = getRetryGuardConfig();
  const retryGuard = {
    ok: retryGuardSnapshot?.ok ?? false,
    configured: retryGuardSnapshot?.configured ?? false,
    reason: retryGuardSnapshot ? retryGuardSnapshot.reason : "balance_unavailable",
    message: retryGuardSnapshot ? retryGuardSnapshot.message : "Retry spend guard could not be read.",
    maxFeeXlm: formatUnits(retryGuardSnapshot?.maxFeeStroops ?? guardConfig.maxFeeStroops, 7, 3),
    reserveXlm: formatUnits(retryGuardSnapshot?.reserveStroops ?? guardConfig.reserveStroops, 7, 3),
    dailySpendXlm: formatUnits(
      retryGuardSnapshot?.dailySpendStroops ?? guardConfig.dailySpendStroops,
      7,
      3,
    ),
    spentXlm: formatUnits(retryGuardSnapshot?.spentStroops ?? 0n, 7, 3),
    remainingSpendXlm: formatUnits(retryGuardSnapshot?.remainingSpendStroops ?? 0n, 7, 3),
    maxNextFeeXlm: formatUnits(retryGuardSnapshot?.maxNextFeeStroops ?? 0n, 7, 3),
    attempts: retryGuardSnapshot?.attempts ?? 0,
    dailyMaxAttempts: retryGuardSnapshot?.dailyMaxAttempts ?? guardConfig.dailyMaxAttempts,
    day: retryGuardSnapshot?.day ?? new Date().toISOString().slice(0, 10),
  };
  let x402Facilitator: X402FacilitatorHealthState = { endpoints: [] };
  try {
    x402Facilitator = readX402FacilitatorHealth();
  } catch (error) {
    errors.push(`x402Facilitator: ${error instanceof Error ? error.message : String(error)}`);
  }
  const missedFillMonitor = await readMissedFillStatus();
  const bgStatus = await readBackgroundRetryStatus();
  const backgroundRetry = {
    enabled: bgStatus.enabled,
    configured: bgStatus.configured,
    intervalMs: bgStatus.intervalMs,
    windowSeconds: bgStatus.windowSeconds,
    maxAttempts: bgStatus.maxAttempts,
    maxPerSweep: bgStatus.maxPerSweep,
    minSpacingSeconds: bgStatus.minSpacingSeconds,
    lastSweep: bgStatus.lastSweep
      ? {
          atIso: bgStatus.lastSweep.atIso,
          ran: bgStatus.lastSweep.ran,
          skipped: bgStatus.lastSweep.skipped ?? null,
          scanned: bgStatus.lastSweep.scanned,
          candidates: bgStatus.lastSweep.candidates,
          attempted: bgStatus.lastSweep.attempted,
          served: bgStatus.lastSweep.served,
          message: bgStatus.lastSweep.message,
        }
      : null,
  };

  const maintenance = maintenanceStatus();
  return {
    ok: errors.length === 0 && peersOk && ethFloatOk && vaultOk && agentFundsOk,
    maintenance: maintenance.active,
    maintenanceSince: maintenance.since,
    maintenanceAgeSeconds: maintenance.ageSeconds,
    network: "testnet",
    router,
    settlement: deployment.stellar.settlement,
    seller: deployment.stellar.seller,
    ethFloatWei: ethFloat.toString(),
    ethFloatEth: formatUnits(ethFloat, 18, 5),
    usdcCollected6: collected.toString(),
    vault7: vault.toString(),
    vaultUsdc: formatUnits(vault, 7, 3),
    peersOk,
    agent: {
      configured: agent !== null,
      address: agent?.address ?? null,
      usdc6: agentUsdc.toString(),
      ethWei: agentEth.toString(),
    },
    retryExecutor: {
      configured: retryKey.address !== null,
      address: retryKey.address,
      xlmStroops: retryXlm.toString(),
      xlm: formatUnits(retryXlm, 7, 3),
      low: retryLow,
      error: retryError,
    },
    retryGuard,
    x402Facilitator,
    missedFillMonitor,
    backgroundRetry,
    checks: { ethFloatOk, vaultOk, peersOk, agentFundsOk },
    errors,
  };
}

export interface InvoiceSummary {
  invoiceId: string;
  status: Invoice["status"];
  amount6: string;
  createdAt: number;
  createdAtIso: string;
  baseTx: string | null;
  receiptUrl: string;
  receiptPage: string;
  links: { base: string | null; lzScan: string | null; stellar: string | null };
}

export interface DashboardState {
  fetchedAt: string;
  health: Health;
  demo: {
    enabled: boolean;
    reason: string | null;
    cooldownSeconds: number;
    running: boolean;
    dailyRuns: number;
    dailyCap: number;
  };
  invoices: InvoiceSummary[];
}

export interface DashboardStateOptions {
  hostname?: string;
  hostedDemo?: boolean;
}

export async function getDashboardState(options: DashboardStateOptions = {}): Promise<DashboardState> {
  const now = unixNow();
  const health = await getHealth();
  const dailyCap = Number(process.env.DEMO_DAILY_RUNS || DEMO_DAILY_RUNS_DEFAULT);
  const db = getInvoiceDb();
  const lastRunAt = Number((await db.kvGet("demo_last_run_at")) ?? 0);
  const cooldownSeconds = cooldownRemaining(now, lastRunAt);
  const dailyRuns = await db.countDemoRunsSince(dayStartUtc(now));
  const invoices = (await db.listInvoices(10)).map((invoice) => ({
    invoiceId: invoice.id,
    status: invoice.status,
    amount6: invoice.price6,
    createdAt: invoice.createdAt,
    createdAtIso: isoTime(invoice.createdAt),
    baseTx: invoice.baseTx,
    receiptUrl: links.receiptApi(invoice.id),
    receiptPage: links.receiptPage(invoice.id),
    links: {
      base: invoice.baseTx ? links.arbTx(invoice.baseTx) : null,
      lzScan: invoice.baseTx || invoice.lzGuid ? links.lzScan((invoice.baseTx ?? invoice.lzGuid) as string) : null,
      stellar: invoice.stellarTx ? links.stellarTx(invoice.stellarTx) : null,
    },
  }));
  const running = await db.isLockHeld(DEMO_RUN_LOCK_NAME, now);
  const gate = evaluateDemoGate({
    hostname: options.hostname ?? "localhost",
    hostedDemo: options.hostedDemo ?? process.env.HOSTED_DEMO === "1",
    running,
    now,
    lastRunAt,
    runsToday: dailyRuns,
    dailyCap,
    agentConfigured: health.agent.configured,
    agentFundsOk: health.checks.agentFundsOk,
    ethFloatOk: health.checks.ethFloatOk,
    vault7: BigInt(health.vault7),
    price7: BigInt(getDeployment().demo.price7),
  });
  // Cooldown and a running call drive the button text, not the paused message.
  const maintenance = maintenanceModeEnabled();
  const softBlock = !gate.ok && (gate.reason === "cooldown" || gate.reason === "running");
  const enabled = !maintenance && (gate.ok || softBlock);
  const reason = maintenance
    ? "Maintenance mode: writes and timers are paused. Reads stay available."
    : gate.ok || softBlock
      ? null
      : gate.error;
  return {
    fetchedAt: new Date().toISOString(),
    health,
    demo: {
      enabled,
      reason,
      cooldownSeconds,
      running,
      dailyRuns,
      dailyCap,
    },
    invoices,
  };
}
