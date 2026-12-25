/** Server-side health reads for the dashboard, health route and demo pre-checks. */
import { Keypair } from "@stellar/stellar-sdk";
import { createPublicClient, http } from "viem";
import { arbitrumSepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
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
} from "./demo-controls";
import { formatUnits, isoTime, unixNow } from "./format";
import { links } from "./links";

export interface Health {
  ok: boolean;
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

export function getDemoAgent(): { address: Hex; privateKey: Hex } | null {
  const key = process.env.DEMO_AGENT_PRIVATE_KEY;
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) return null;
  const account = privateKeyToAccount(key as Hex);
  return { address: account.address, privateKey: key as Hex };
}

/** Dedicated retry executor public key from STELLAR_RETRY_SECRET. Never returns the secret. */
function readRetryExecutorKey(): { address: string | null; error: string | null } {
  const secret = process.env.STELLAR_RETRY_SECRET;
  if (!secret) return { address: null, error: null };
  try {
    return { address: Keypair.fromSecret(secret).publicKey(), error: null };
  } catch {
    return { address: null, error: "STELLAR_RETRY_SECRET is not a valid Stellar secret key." };
  }
}

function xlmToStroops(text: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(text.trim());
  if (!match) throw new Error("Horizon returned an invalid XLM balance.");
  const frac = (match[2] ?? "").padEnd(7, "0");
  return BigInt(match[1] ?? "0") * 10_000_000n + BigInt(frac);
}

async function readXlmBalance(address: string): Promise<bigint> {
  const horizon = (process.env.HORIZON_URL || "https://horizon-testnet.stellar.org").replace(/\/+$/, "");
  const response = await fetch(`${horizon}/accounts/${address}`, {
    headers: { accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error(`Horizon account request failed (HTTP ${response.status}).`);
  const payload = (await response.json().catch(() => ({}))) as {
    balances?: { asset_type?: string; balance?: string }[];
  };
  const native = payload.balances?.find((balance) => balance.asset_type === "native");
  return xlmToStroops(native?.balance ?? "0");
}

export async function getHealth(): Promise<Health> {
  const deployment = getDeployment();
  const router = deployment.arbitrumSepolia.router;
  const errors: string[] = [];
  const rpcUrl = arbRpcUrl(deployment);
  const agent = getDemoAgent();
  const retryKey = readRetryExecutorKey();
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

  return {
    ok: errors.length === 0 && peersOk && ethFloatOk && vaultOk && agentFundsOk,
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

export function getDemoProcessState(): { running: boolean } {
  const state = globalThis as typeof globalThis & { __passportDemoRunning?: boolean };
  return { running: state.__passportDemoRunning === true };
}

export function setDemoRunning(running: boolean): void {
  const state = globalThis as typeof globalThis & { __passportDemoRunning?: boolean };
  state.__passportDemoRunning = running;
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
  const lastRunAt = Number(db.kvGet("demo_last_run_at") ?? 0);
  const cooldownSeconds = cooldownRemaining(now, lastRunAt);
  const dailyRuns = db.countDemoRunsSince(dayStartUtc(now));
  const invoices = db.listInvoices(10).map((invoice) => ({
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
  const running = getDemoProcessState().running;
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
  const softBlock = !gate.ok && (gate.reason === "cooldown" || gate.reason === "running");
  const enabled = gate.ok || softBlock;
  const reason = gate.ok || softBlock ? null : gate.error;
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
