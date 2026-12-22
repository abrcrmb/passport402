/** Server-side health reads for the dashboard, health route and demo pre-checks. */
import { createPublicClient, http } from "viem";
import { arbitrumSepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { readEthFloat, readStellarPeer, readUsdcBalance, readUsdcCollected } from "@passport402/sdk/evm";
import { createStellarReaderFromDeployment } from "@passport402/sdk/stellar";
import type { Deployment, Hex, Invoice } from "@passport402/sdk";
import { deployment } from "./deployment";
import { getInvoiceDb } from "./db";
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

export async function getHealth(): Promise<Health> {
  const deployment = getDeployment();
  const router = deployment.arbitrumSepolia.router;
  const errors: string[] = [];
  const rpcUrl = arbRpcUrl(deployment);
  const agent = getDemoAgent();
  const publicClient = createPublicClient({ chain: arbitrumSepolia, transport: http(rpcUrl) });
  const reader = createStellarReaderFromDeployment(deployment, deployment.stellar.seller);

  const [ethFloatRes, collectedRes, vaultRes, peerRes, agentUsdcRes, agentEthRes] =
    await Promise.allSettled([
      readEthFloat(router, rpcUrl),
      readUsdcCollected(router, rpcUrl),
      reader.vaultBalance(),
      readStellarPeer(router, rpcUrl),
      agent ? readUsdcBalance(deployment.arbitrumSepolia.usdc, agent.address, rpcUrl) : Promise.resolve(0n),
      agent ? publicClient.getBalance({ address: agent.address }) : Promise.resolve(0n),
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

export async function getDashboardState(): Promise<DashboardState> {
  const now = unixNow();
  const health = await getHealth();
  const date = new Date();
  const dayStart = Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 1000);
  const dailyCap = Number(process.env.DEMO_DAILY_RUNS || "100");
  const db = getInvoiceDb();
  const lastRunAt = Number(db.kvGet("demo_last_run_at") ?? 0);
  const cooldownSeconds = lastRunAt ? Math.max(0, 20 - (now - lastRunAt)) : 0;
  const dailyRuns = db.countDemoRunsSince(dayStart);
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
  const fundsOk = health.checks.agentFundsOk;
  const enabled = fundsOk && dailyRuns < dailyCap;
  const reason = !health.agent.configured
    ? "Demo agent key is not set."
    : !fundsOk
      ? "Demo paused: low test funds."
      : dailyRuns >= dailyCap
        ? "Demo paused: daily run limit reached."
        : null;
  return {
    fetchedAt: new Date().toISOString(),
    health,
    demo: {
      enabled,
      reason,
      cooldownSeconds,
      running: getDemoProcessState().running,
      dailyRuns,
      dailyCap,
    },
    invoices,
  };
}
