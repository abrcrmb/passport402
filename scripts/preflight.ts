/**
 * Passport 402 judging runway preflight.
 *
 * Reads the hosted dashboard state and checks what is left before the demo
 * or judging session: remaining demo runs, funded runway (agent USDC, vault
 * USDC, router ETH float), retry safety (spend guard, background sweep),
 * operator auth gate and 402 challenges on the paid endpoints.
 *
 * Usage:
 *   npm run preflight
 *   npm run preflight -- --remote https://passport402.up.railway.app
 *
 * Testnet only. No keys needed. Exits 1 when any check fails.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PAYMENT_REQUIRED_HEADER,
  decodePaymentRequired,
} from "../packages/sdk/src/challenge.ts";
import { loadDeployment } from "../packages/sdk/src/deployment.ts";
import type { Deployment } from "../packages/sdk/src/types.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BASE = "https://passport402.up.railway.app";
const DEADLINE_ISO = "2026-12-29T20:00:00Z";

const PRICE6 = 250_000n; // 0.25 USDC at 6 dp
const PRICE7 = 2_500_000n; // 0.25 USDC at 7 dp
const FLOAT_FLOOR_WEI = 5_000_000_000_000_000n; // 0.005 ETH
const LZ_FEE_WEI = 1_854_820_293_091_423n; // observed 0.0018548 ETH per run at the 200M option (2026-12-27)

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

function argValue(name: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === name) return args[i + 1];
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return undefined;
}

function positionalBase(): string | undefined {
  return process.argv.slice(2).find((arg) => /^https?:\/\//.test(arg));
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

function trim(value: bigint, decimals: number, places: number): string {
  const text = value.toString().padStart(decimals + 1, "0");
  const whole = text.slice(0, text.length - decimals);
  const frac = text.slice(text.length - decimals, text.length - decimals + places).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface DashboardState {
  fetchedAt?: string;
  health?: {
    ok?: boolean;
    ethFloatWei?: string;
    vault7?: string;
    usdcCollected6?: string;
    retryExecutor?: { configured?: boolean; xlm?: string; low?: boolean; error?: string | null };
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
      maxNextFeeXlm?: string;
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
    agent?: { configured?: boolean; address?: string | null; usdc6?: string; ethWei?: string };
    checks?: Record<string, boolean>;
    errors?: string[];
  };
  demo?: {
    enabled?: boolean;
    reason?: string | null;
    cooldownSeconds?: number;
    dailyRuns?: number;
    dailyCap?: number;
  };
  invoices?: unknown[];
}

async function checkChallenge(url: string, deployment: Deployment, label: string): Promise<void> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: "manual" });
    const header = response.headers.get(PAYMENT_REQUIRED_HEADER);
    if (response.status !== 402) {
      record("FAIL", label, `returned HTTP ${response.status}, expected 402`);
      return;
    }
    if (!header) {
      record("FAIL", label, `402 response has no ${PAYMENT_REQUIRED_HEADER} header`);
      return;
    }
    const challenge = decodePaymentRequired(header);
    const accept = challenge.accepts.find((item) => item.scheme === "passport");
    const exact = challenge.accepts.find((item) => item.scheme === "exact");
    if (!accept) {
      record("FAIL", label, "challenge has no passport payment option");
      return;
    }
    const arb = deployment.arbitrumSepolia;
    const problems: string[] = [];
    if (BigInt(accept.amount) !== PRICE6) problems.push(`amount ${accept.amount}, expected ${PRICE6}`);
    if (accept.asset.toLowerCase() !== arb.usdc.toLowerCase()) problems.push("asset is not Arbitrum Sepolia USDC");
    if (accept.payTo.toLowerCase() !== arb.router.toLowerCase()) problems.push("payTo is not PassportRouter");
    if (accept.extra.stellarSeller !== deployment.stellar.seller) problems.push("stellarSeller mismatch");
    if (accept.extra.stellarSettlement !== deployment.stellar.settlement) problems.push("stellarSettlement mismatch");
    if (!/^0x[0-9a-fA-F]{64}$/.test(accept.extra.invoiceId) || /^0x0+$/.test(accept.extra.invoiceId)) {
      problems.push("invoiceId is not a non-zero 32-byte hex id");
    }
    if (!exact) {
      problems.push("challenge has no standard exact Stellar option");
    } else {
      if (exact.network !== "stellar:testnet") problems.push(`exact network ${exact.network}`);
      if (BigInt(exact.amount) !== PRICE7) problems.push(`exact amount ${exact.amount}, expected ${PRICE7}`);
      if (exact.asset !== deployment.stellar.usdcSac) problems.push("exact asset is not Stellar USDC SAC");
      if (exact.payTo !== deployment.stellar.seller) problems.push("exact payTo is not the seller");
      if (exact.extra.areFeesSponsored !== true) problems.push("exact fees are not marked sponsored");
    }
    if (problems.length > 0) {
      record("FAIL", label, problems.join("; "));
      return;
    }
    record(
      "OK",
      label,
      `402 passport + exact, 0.25 USDC, eip155:${arb.chainId} router and stellar:testnet seller, invoice ${accept.extra.invoiceId.slice(0, 10)}...`,
    );
  } catch (error) {
    record("FAIL", label, errorText(error));
  }
}

async function main(): Promise<void> {
  loadEnv();
  const base = (argValue("--remote") ?? positionalBase() ?? DEFAULT_BASE).replace(/\/+$/, "");
  const deployment = loadDeployment();
  const fetchedAt = new Date();
  console.log(`Passport 402 preflight (${base})`);
  console.log("");

  const deadline = new Date(DEADLINE_ISO);
  const deadlineHours = (deadline.getTime() - fetchedAt.getTime()) / 3_600_000;
  if (deadlineHours <= 0) {
    record("FAIL", "deadline", `submission deadline ${DEADLINE_ISO} has passed`);
  } else {
    const days = Math.floor(deadlineHours / 24);
    const hours = Math.round(deadlineHours - days * 24);
    record("OK", "deadline", `${days} d ${hours} h left until ${DEADLINE_ISO}`);
  }

  let state: DashboardState | null = null;
  try {
    const response = await fetch(`${base}/api/dashboard/state`, {
      signal: AbortSignal.timeout(30_000),
      cache: "no-store",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    state = (await response.json()) as DashboardState;
    record(
      "OK",
      "hosted state",
      `${base}/api/dashboard/state read at ${state.fetchedAt ?? new Date().toISOString()}`,
    );
  } catch (error) {
    record("FAIL", "hosted state", errorText(error));
    finish();
    return;
  }

  const health = state.health ?? {};
  const checks = health.checks ?? {};
  if (health.ok === true) {
    record("OK", "hosted health", `ok; peers=${String(checks.peersOk)}, errors=${(health.errors ?? []).length}`);
  } else {
    record(
      "FAIL",
      "hosted health",
      `ok=${String(health.ok)}; errors=${(health.errors ?? []).join(" | ") || "none"}`,
    );
  }

  // Runway: remaining demo cap today and funded runs before the next top-up.
  const dailyRuns = Number(state.demo?.dailyRuns ?? 0);
  const dailyCap = Number(state.demo?.dailyCap ?? 0);
  const capLeft = Math.max(0, dailyCap - dailyRuns);
  const agentUsdc = BigInt(health.agent?.usdc6 ?? "0");
  const vault7 = BigInt(health.vault7 ?? "0");
  const ethFloat = BigInt(health.ethFloatWei ?? "0");
  const agentRuns = agentUsdc / PRICE6;
  const vaultRuns = vault7 / PRICE7;
  const floatRuns = ethFloat > FLOAT_FLOOR_WEI ? (ethFloat - FLOAT_FLOOR_WEI) / LZ_FEE_WEI : 0n;
  const fundedRuns = [BigInt(capLeft), agentRuns, vaultRuns, floatRuns].reduce((low, value) =>
    value < low ? value : low,
  );
  record(
    fundedRuns >= 3n ? "OK" : fundedRuns >= 1n ? "WARN" : "FAIL",
    "judging runway",
    `${fundedRuns} funded demo runs possible now: cap left ${capLeft} (${dailyRuns}/${dailyCap} used today), agent ${agentRuns} (${trim(agentUsdc, 6, 2)} USDC), vault ${vaultRuns} (${trim(vault7, 7, 2)} USDC), float ${floatRuns} (${trim(ethFloat, 18, 6)} ETH above the 0.005 floor at ${Number(LZ_FEE_WEI) / 1e18} ETH per run)`,
  );
  record(
    checks.ethFloatOk && checks.vaultOk && checks.peersOk && checks.agentFundsOk ? "OK" : "FAIL",
    "hosted health checks",
    `ethFloatOk=${String(checks.ethFloatOk)}, vaultOk=${String(checks.vaultOk)}, peersOk=${String(checks.peersOk)}, agentFundsOk=${String(checks.agentFundsOk)}`,
  );

  const cooldown = Number(state.demo?.cooldownSeconds ?? 0);
  if (state.demo?.enabled !== true) {
    record("FAIL", "demo button", state.demo?.reason ?? "disabled");
  } else if (cooldown > 0) {
    record("WARN", "demo button", `enabled, cooldown ${cooldown} s`);
  } else {
    record("OK", "demo button", "enabled, no cooldown");
  }

  // Retry safety: spend guard and background sweep.
  const guard = health.retryGuard;
  if (!guard) {
    record("WARN", "retry spend guard", "health has no retryGuard field (older deployment)");
  } else if (!guard.configured) {
    record("WARN", "retry spend guard", guard.message ?? "STELLAR_RETRY_SECRET is not set");
  } else if (!guard.ok) {
    record("WARN", "retry spend guard", guard.message ?? `blocked (${guard.reason ?? "unknown"})`);
  } else {
    record(
      "OK",
      "retry spend guard",
      `max fee ${guard.maxFeeXlm} XLM, reserve ${guard.reserveXlm} XLM, daily ${guard.spentXlm}/${guard.dailySpendXlm} XLM and ${guard.attempts}/${guard.dailyMaxAttempts} attempts (${guard.day} UTC), ${guard.remainingSpendXlm} XLM left`,
    );
  }
  const executor = health.retryExecutor;
  record(
    executor?.configured && !executor.error && !executor.low ? "OK" : "WARN",
    "retry executor",
    executor?.configured
      ? executor.error
        ? `balance read failed: ${executor.error}`
        : `${executor.address ?? "unknown"}: ${executor.xlm} XLM${executor.low ? " (low, warn < 5 XLM)" : ""}`
      : (executor?.error ?? "STELLAR_RETRY_SECRET is not set"),
  );
  const bg = health.backgroundRetry;
  if (!bg) {
    record("WARN", "background retry", "health has no backgroundRetry field (older deployment)");
  } else if (!bg.enabled) {
    record("WARN", "background retry", "disabled (BACKGROUND_RETRY=0)");
  } else if (!bg.configured) {
    record("WARN", "background retry", "STELLAR_RETRY_SECRET is not set; sweep is idle");
  } else {
    const sweep = bg.lastSweep;
    const text = `every ${Math.round((bg.intervalMs ?? 0) / 1000)} s; ${
      sweep
        ? `last sweep ${sweep.atIso ?? "?"}: ${
            sweep.ran
              ? `${sweep.attempted ?? 0} attempted, ${sweep.served ?? 0} served`
              : `skipped (${sweep.skipped ?? "unknown"})`
          }${sweep.message ? ` (${sweep.message})` : ""}`
        : "no sweep recorded yet"
    }`;
    record(sweep && sweep.ran === false && sweep.skipped === "budget" ? "WARN" : "OK", "background retry", text);
  }

  // Operator auth gate.
  try {
    const response = await fetch(`${base}/operator`, {
      signal: AbortSignal.timeout(30_000),
      redirect: "manual",
    });
    const challenge = response.headers.get("www-authenticate") ?? "";
    if (response.status === 401 && /^Basic/i.test(challenge)) {
      record("OK", "operator auth gate", `/operator returns 401 with a Basic challenge`);
    } else if (response.status === 503) {
      record("FAIL", "operator auth gate", "/operator returns 503: OPERATOR_TOKEN is not set");
    } else {
      record("FAIL", "operator auth gate", `/operator returned HTTP ${response.status} without a 401 Basic challenge`);
    }
  } catch (error) {
    record("FAIL", "operator auth gate", errorText(error));
  }

  await checkChallenge(`${base}/api/premium/asset-report`, deployment, "402 challenge: asset-report");
  await checkChallenge(
    `${base}/api/premium/account-summary?account=${deployment.stellar.seller}`,
    deployment,
    "402 challenge: account-summary",
  );
  await checkChallenge(`${base}/api/premium/latest-ledger`, deployment, "402 challenge: latest-ledger");

  finish();
}

function finish(): void {
  const ok = results.filter((item) => item.status === "OK").length;
  const warn = results.filter((item) => item.status === "WARN").length;
  const fail = results.filter((item) => item.status === "FAIL").length;
  console.log("");
  console.log(`preflight: ${results.length} checks, ${ok} ok, ${warn} warn, ${fail} fail`);
  if (fail > 0) {
    console.log("preflight FAILED");
    process.exitCode = 1;
  } else {
    console.log(warn > 0 ? "preflight PASSED with warnings" : "preflight PASSED");
  }
}

main().catch((error: unknown) => {
  console.error(errorText(error));
  process.exit(1);
});
