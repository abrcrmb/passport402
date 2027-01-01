#!/usr/bin/env node
/**
 * Judge-readiness low-balance and low-cap alert.
 *
 * Reads the public hosted dashboard state, checks router ETH float, demo agent
 * USDC, settlement vault USDC, retry executor XLM, retry spend guard and the
 * daily demo cap, and posts one JSON alert to ALERT_WEBHOOK_URL when any check
 * is below threshold. Never prints the webhook URL or auth value.
 *
 * Usage:
 *   node scripts/judge-readiness-alert.mjs
 *   node scripts/judge-readiness-alert.mjs --dry-run
 *   node scripts/judge-readiness-alert.mjs --test
 */

import {
  buildJudgeAlertPayload,
  evaluateJudgeReadiness,
  sendOpsAlert,
} from "./lib/ops-alert.mjs";

const DEFAULT_STATE_URL = "https://passport402.up.railway.app/api/dashboard/state";

function parseArgs(argv) {
  const result = { dryRun: false, test: false, help: false, stateUrl: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") result.dryRun = true;
    else if (arg === "--test") result.test = true;
    else if (arg === "--help" || arg === "-h") result.help = true;
    else if (arg === "--state-url") result.stateUrl = argv[++i] ?? "";
    else if (arg.startsWith("--state-url=")) result.stateUrl = arg.slice("--state-url=".length);
    else throw new Error(`Unknown option: ${arg}`);
  }
  return result;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("Usage: node scripts/judge-readiness-alert.mjs [--state-url URL] [--dry-run] [--test]");
    console.log("Checks hosted balances and daily caps. Sends one JSON alert when below threshold.");
    return;
  }
  const webhookUrl = (process.env.ALERT_WEBHOOK_URL ?? "").trim();
  const webhookAuth = (process.env.ALERT_WEBHOOK_AUTH ?? "").trim();

  if (args.test) {
    const payload = {
      event: "judge_readiness_test",
      test: true,
      generatedAt: new Date().toISOString(),
      count: 0,
      issues: [],
      text: "Passport 402: test judge-readiness alert. No real balance or daily-cap issue.",
    };
    const result = await sendOpsAlert({ webhookUrl, webhookAuth, payload });
    console.log(`[judge-alert] TEST SENT: HTTP ${result.status}.`);
    return;
  }

  const stateUrl = (args.stateUrl || process.env.JUDGE_STATE_URL || DEFAULT_STATE_URL).trim();
  const response = await fetch(stateUrl, {
    headers: { accept: "application/json", "user-agent": "passport402-judge-alert" },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Hosted state endpoint returned HTTP ${response.status}.`);
  const state = await response.json();
  const evaluation = evaluateJudgeReadiness(state);
  const metrics = evaluation.metrics;
  console.log(
    `[judge-alert] state: capLeft=${metrics.capLeft ?? "?"}/${metrics.dailyCap ?? "?"}` +
      ` agentRuns=${metrics.agentRuns ?? "?"} (${metrics.agentUsdc ?? "?"} USDC)` +
      ` vaultRuns=${metrics.vaultRuns ?? "?"} (${metrics.vaultUsdc ?? "?"} USDC)` +
      ` floatRuns=${metrics.floatRuns ?? "?"} (${metrics.ethFloat ?? "?"} ETH)` +
      ` retryExecutorXlm=${metrics.retryExecutorXlm ?? "?"} issues=${evaluation.issues.length}`,
  );
  if (evaluation.ok) {
    console.log("[judge-alert] OK: balances and daily caps are above alert thresholds.");
    return;
  }
  for (const issue of evaluation.issues) {
    console.log(`[judge-alert] ISSUE ${issue.code}: ${issue.message}`);
  }
  if (args.dryRun) {
    console.log("[judge-alert] DRY RUN: no alert sent.");
    return;
  }
  const payload = buildJudgeAlertPayload(evaluation, state);
  const result = await sendOpsAlert({ webhookUrl, webhookAuth, payload });
  console.log(
    `[judge-alert] SENT: ${payload.count} issue(s) (${payload.issueCodes.join(",")}), HTTP ${result.status}.`,
  );
}

async function run() {
  try {
    await main();
  } catch (error) {
    console.error(`[judge-alert] FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await run();
}
