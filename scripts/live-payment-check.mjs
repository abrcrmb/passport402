#!/usr/bin/env node
/**
 * Scheduled live testnet payment check. No dependencies.
 *
 * Calls the hosted demo run (one small testnet payment, 0.25 test USDC, capped
 * by the demo daily budget), then verifies the receipt and payload. Alerts to
 * ALERT_WEBHOOK_URL on failure or when the full flow exceeds the latency limit.
 * Never prints secrets, webhook URLs or authorization values.
 *
 * Usage:
 *   node scripts/live-payment-check.mjs [--base-url URL] [--resource NAME]
 *     [--max-seconds N] [--dry-run] [--test-alert]
 */

import { sendOpsAlert } from "./lib/ops-alert.mjs";

const DEFAULT_BASE_URL = "https://passport402.up.railway.app";
const DEFAULT_RESOURCE = "latest-ledger";
const DEFAULT_MAX_SECONDS = 90;
const RESOURCES = new Set(["asset-report", "account-summary", "latest-ledger"]);
const HEX32 = /^0x[0-9a-f]{64}$/i;
const HEX64 = /^[0-9a-f]{64}$/i;

function positiveNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function parseArgs(argv) {
  const result = {
    help: false,
    dryRun: false,
    testAlert: false,
    baseUrl: "",
    resource: "",
    maxSeconds: "",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") result.help = true;
    else if (arg === "--dry-run") result.dryRun = true;
    else if (arg === "--test-alert") result.testAlert = true;
    else if (arg === "--base-url") result.baseUrl = argv[++i] ?? "";
    else if (arg.startsWith("--base-url=")) result.baseUrl = arg.slice("--base-url=".length);
    else if (arg === "--resource") result.resource = argv[++i] ?? "";
    else if (arg.startsWith("--resource=")) result.resource = arg.slice("--resource=".length);
    else if (arg === "--max-seconds") result.maxSeconds = argv[++i] ?? "";
    else if (arg.startsWith("--max-seconds=")) result.maxSeconds = arg.slice("--max-seconds=".length);
    else throw new Error(`Unknown option: ${arg}`);
  }
  return result;
}

/** Pure check of a hosted health object, demo run response and receipt. */
export function evaluateLiveCheck({
  health,
  healthStatus,
  runStatus,
  runBody,
  receiptStatus,
  receiptBody,
  elapsedMs,
  maxSeconds = DEFAULT_MAX_SECONDS,
}) {
  const errors = [];
  if (healthStatus !== 200) errors.push(`Health endpoint returned HTTP ${healthStatus}.`);
  if (!health || typeof health !== "object") {
    errors.push("Health response is not a JSON object.");
  } else {
    if (health.ok !== true) errors.push("Hosted health is not OK.");
    if (health.network !== "testnet") errors.push(`Hosted health network is ${String(health.network)}, expected testnet.`);
    if (Array.isArray(health.errors) && health.errors.length > 0) {
      errors.push(`Hosted health errors: ${health.errors.filter(Boolean).join(" | ").slice(0, 200)}`);
    }
  }

  if (runStatus !== 200) errors.push(`Demo run returned HTTP ${runStatus}.`);
  const run = runBody && typeof runBody === "object" ? runBody : {};
  if (run.ok !== true) errors.push(`Demo run was not OK: ${String(run.error ?? "ok is not true").slice(0, 200)}`);
  if (run.status !== undefined && run.status !== 200) errors.push(`Demo run body status is ${String(run.status)}.`);
  const invoiceId = typeof run.invoiceId === "string" ? run.invoiceId.toLowerCase() : "";
  const baseTx = typeof run.baseTx === "string" ? run.baseTx.toLowerCase() : "";
  const lzGuid = typeof run.lzGuid === "string" ? run.lzGuid.toLowerCase() : "";
  const stellarTx = typeof run.stellarTx === "string" ? run.stellarTx.toLowerCase() : "";
  if (!HEX32.test(invoiceId)) errors.push("Demo run did not return a valid invoice id.");
  if (!HEX32.test(baseTx)) errors.push("Demo run did not return a valid Arbitrum transaction hash.");
  if (!HEX32.test(lzGuid)) errors.push("Demo run did not return a valid LayerZero GUID.");
  if (!HEX64.test(stellarTx)) errors.push("Demo run did not return a valid Stellar transaction hash.");
  const payload = run.body;
  if (!payload || typeof payload !== "object") {
    errors.push("Demo run body is not a JSON object.");
  } else if (payload.network !== "testnet") {
    errors.push(`Demo run payload network is ${String(payload.network)}, expected testnet.`);
  }

  if (receiptStatus !== 200) errors.push(`Receipt request returned HTTP ${receiptStatus}.`);
  const receipt = receiptBody && typeof receiptBody === "object" ? receiptBody : {};
  if (receipt.status !== "served") errors.push(`Receipt status is ${String(receipt.status ?? "missing")}, expected served.`);
  if (baseTx && String(receipt.baseTx ?? "").toLowerCase() !== baseTx) {
    errors.push("Receipt baseTx does not match the demo run.");
  }
  if (stellarTx && String(receipt.stellarTx ?? "").toLowerCase() !== stellarTx) {
    errors.push("Receipt stellarTx does not match the demo run.");
  }
  if (receipt.payload === null || receipt.payload === undefined) {
    errors.push("Receipt payload is missing.");
  }

  const limitMs = positiveNumber(maxSeconds, DEFAULT_MAX_SECONDS) * 1000;
  const safeElapsed = Number.isFinite(Number(elapsedMs)) ? Number(elapsedMs) : 0;
  const slow = safeElapsed > limitMs;
  return {
    ok: errors.length === 0 && !slow,
    errors,
    slow,
    elapsedMs: safeElapsed,
    elapsedSeconds: Number((safeElapsed / 1000).toFixed(1)),
    maxSeconds: limitMs / 1000,
    invoiceId,
    baseTx,
    stellarTx,
    lzGuid,
    resource: typeof run.resource === "string" ? run.resource : null,
  };
}

/** Build one JSON alert payload. Contains no secrets or webhook values. */
export function buildLiveCheckAlertPayload(result, { test = false, nowMs = Date.now(), testBaseUrl = "" } = {}) {
  if (test) {
    return {
      event: "live_payment_check_test",
      test: true,
      generatedAt: new Date(nowMs).toISOString(),
      count: 0,
      errors: [],
      slow: false,
      text: "Passport 402: test live-payment-check alert. No payment was made.",
    };
  }
  const issues = [...(result.errors ?? [])];
  if (result.slow) {
    issues.push(`Payment check was slow: ${result.elapsedSeconds}s, limit ${result.maxSeconds}s.`);
  }
  const lines = issues.map((issue) => `- ${issue}`).join("\n");
  return {
    event: "live_payment_check",
    generatedAt: new Date(nowMs).toISOString(),
    count: issues.length,
    errors: result.errors ?? [],
    slow: result.slow === true,
    elapsedSeconds: result.elapsedSeconds,
    maxSeconds: result.maxSeconds,
    resource: result.resource,
    invoiceId: result.invoiceId || null,
    baseTx: result.baseTx || null,
    text: `Passport 402: live payment check ${result.slow && (result.errors ?? []).length === 0 ? "slow" : "failed"}${testBaseUrl ? ` on ${testBaseUrl}` : ""}\n${lines}`,
  };
}

async function fetchJson(url, init, timeoutMs) {
  const response = await fetch(url, {
    ...init,
    headers: { accept: "application/json", "user-agent": "passport402-live-check", ...(init?.headers ?? {}) },
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

async function sendAlert(webhookUrl, webhookAuth, payload) {
  return sendOpsAlert({ webhookUrl, webhookAuth, payload });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: node scripts/live-payment-check.mjs [--base-url URL] [--resource latest-ledger|asset-report|account-summary] [--max-seconds N] [--dry-run] [--test-alert]",
    );
    console.log("Runs one capped testnet payment through the hosted demo flow and alerts on failure or slow latency.");
    return;
  }
  const env = process.env;
  const webhookUrl = (env.ALERT_WEBHOOK_URL ?? "").trim();
  const webhookAuth = (env.ALERT_WEBHOOK_AUTH ?? "").trim();

  if (args.testAlert) {
    const payload = buildLiveCheckAlertPayload(null, { test: true });
    if (args.dryRun) {
      console.log("[live-payment-check] DRY RUN test alert; no alert sent.");
      return;
    }
    const result = await sendAlert(webhookUrl, webhookAuth, payload);
    console.log(`[live-payment-check] TEST ALERT SENT: HTTP ${result.status}.`);
    return;
  }

  const base = (args.baseUrl || env.LIVE_CHECK_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) throw new Error("Base URL must start with http:// or https://.");
  const resource = (args.resource || env.LIVE_CHECK_RESOURCE || DEFAULT_RESOURCE).trim();
  if (!RESOURCES.has(resource)) throw new Error("Resource must be asset-report, account-summary or latest-ledger.");
  const maxSeconds = positiveNumber(args.maxSeconds || env.LIVE_CHECK_MAX_SECONDS, DEFAULT_MAX_SECONDS);

  let healthStatus = 0;
  let health = null;
  try {
    const result = await fetchJson(`${base}/api/health`, {}, 25_000);
    healthStatus = result.status;
    health = result.body;
  } catch {
    healthStatus = 0;
  }

  let runStatus = 0;
  let runBody = null;
  let receiptStatus = 0;
  let receiptBody = null;
  let elapsedMs = 0;
  if (healthStatus === 200 && health && health.ok === true) {
    const startedAt = Date.now();
    try {
      const result = await fetchJson(
        `${base}/api/demo/run`,
        {
          method: "POST",
          headers: { "content-type": "application/json", origin: new URL(base).origin },
          body: JSON.stringify({ resource }),
        },
        (maxSeconds + 90) * 1000,
      );
      runStatus = result.status;
      runBody = result.body;
    } catch (error) {
      runStatus = 0;
      runBody = { ok: false, error: `Demo run request failed: ${error instanceof Error ? error.message : String(error)}` };
    }
    elapsedMs = Date.now() - startedAt;
    const invoiceId = runBody && typeof runBody.invoiceId === "string" ? runBody.invoiceId : "";
    if (runStatus === 200 && /^0x[0-9a-f]{64}$/i.test(invoiceId)) {
      try {
        const result = await fetchJson(`${base}/api/passport/receipt/${invoiceId}`, {}, 25_000);
        receiptStatus = result.status;
        receiptBody = result.body;
      } catch {
        receiptStatus = 0;
      }
    }
  }

  const evaluation = evaluateLiveCheck({
    health,
    healthStatus,
    runStatus,
    runBody,
    receiptStatus,
    receiptBody,
    elapsedMs,
    maxSeconds,
  });
  if (evaluation.ok) {
    console.log(
      `[live-payment-check] OK resource=${resource} elapsed=${evaluation.elapsedSeconds}s invoice=${evaluation.invoiceId} baseTx=${evaluation.baseTx} stellarTx=${evaluation.stellarTx}`,
    );
    return;
  }

  console.error(
    `[live-payment-check] ${evaluation.slow ? "SLOW" : "FAIL"}: elapsed=${evaluation.elapsedSeconds}s limit=${evaluation.maxSeconds}s errors=${evaluation.errors.length}`,
  );
  for (const error of evaluation.errors) console.error(`[live-payment-check] ISSUE: ${error}`);
  if (evaluation.slow) console.error(`[live-payment-check] ISSUE: flow took ${evaluation.elapsedSeconds}s, above ${evaluation.maxSeconds}s.`);
  if (!args.dryRun) {
    const payload = buildLiveCheckAlertPayload(evaluation, { testBaseUrl: base });
    try {
      const result = await sendAlert(webhookUrl, webhookAuth, payload);
      console.log(`[live-payment-check] ALERT SENT: HTTP ${result.status}.`);
    } catch (error) {
      console.error(`[live-payment-check] ALERT FAILED: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    console.log("[live-payment-check] DRY RUN: no alert sent.");
  }
  process.exitCode = 1;
}

async function run() {
  try {
    await main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[live-payment-check] FAIL: ${message.replace(/\s+/g, " ").slice(0, 300)}`);
    try {
      const payload = buildLiveCheckAlertPayload(
        {
          errors: [message.replace(/\s+/g, " ").slice(0, 300)],
          slow: false,
          elapsedSeconds: 0,
          maxSeconds: DEFAULT_MAX_SECONDS,
          resource: null,
          invoiceId: "",
          baseTx: "",
        },
        {},
      );
      const webhookUrl = (process.env.ALERT_WEBHOOK_URL ?? "").trim();
      const webhookAuth = (process.env.ALERT_WEBHOOK_AUTH ?? "").trim();
      if (webhookUrl) await sendAlert(webhookUrl, webhookAuth, payload);
    } catch {
      // Alert failure must not hide the original failure.
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await run();
}
