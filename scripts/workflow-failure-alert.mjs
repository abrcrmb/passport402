#!/usr/bin/env node
/**
 * Failed-workflow alert sender.
 *
 * Called by the `workflow_run` GitHub Actions workflow after a watched workflow
 * fails on main. Posts one JSON alert to ALERT_WEBHOOK_URL. Never prints the
 * webhook URL, authorization value or secrets.
 *
 * Usage:
 *   node scripts/workflow-failure-alert.mjs [--dry-run] [--test]
 */

import { buildWorkflowFailurePayload, sendOpsAlert } from "./lib/ops-alert.mjs";

function parseArgs(argv) {
  const result = { dryRun: false, test: false, help: false };
  for (const arg of argv) {
    if (arg === "--dry-run") result.dryRun = true;
    else if (arg === "--test") result.test = true;
    else if (arg === "--help" || arg === "-h") result.help = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return result;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log("Usage: node scripts/workflow-failure-alert.mjs [--dry-run] [--test]");
    console.log("Reads WORKFLOW_NAME, WORKFLOW_CONCLUSION, WORKFLOW_URL and optional branch/trigger/actor env values.");
    return;
  }
  const env = process.env;
  const workflow = args.test ? "Passport 402 test workflow" : (env.WORKFLOW_NAME ?? "").trim();
  const conclusion = args.test ? "failure" : (env.WORKFLOW_CONCLUSION ?? "").trim();
  if (!workflow || !conclusion) {
    throw new Error("WORKFLOW_NAME and WORKFLOW_CONCLUSION are required.");
  }
  const payload = buildWorkflowFailurePayload(
    {
      workflow,
      conclusion,
      runUrl: args.test
        ? "https://github.com/waypoint-works/passport402/actions"
        : env.WORKFLOW_URL,
      branch: args.test ? "main" : env.WORKFLOW_BRANCH,
      trigger: args.test ? "workflow_dispatch" : env.WORKFLOW_EVENT,
      actor: args.test ? "test" : env.WORKFLOW_ACTOR,
      runId: args.test ? "test" : env.WORKFLOW_RUN_ID,
    },
    Date.now(),
    { test: args.test },
  );
  if (args.dryRun) {
    console.log(
      `[workflow-alert] DRY RUN: ${payload.workflow} (${payload.conclusion}) on ${payload.branch}; no alert sent.`,
    );
    return;
  }
  const result = await sendOpsAlert({
    webhookUrl: env.ALERT_WEBHOOK_URL,
    webhookAuth: env.ALERT_WEBHOOK_AUTH,
    payload,
  });
  console.log(
    `[workflow-alert] SENT: ${payload.workflow} (${payload.conclusion}) on ${payload.branch}, HTTP ${result.status}.`,
  );
}

async function run() {
  try {
    await main();
  } catch (error) {
    console.error(`[workflow-alert] FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await run();
}
