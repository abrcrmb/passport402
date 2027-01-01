/**
 * Shared helpers for judge-readiness and failed-workflow alerts.
 *
 * No dependencies. Never logs or returns webhook URLs, auth headers or
 * secrets. The ntfy topic receives the JSON payload as the message body.
 */

export const OPS_ALERT_LIMITS = Object.freeze({
  minDemoRuns: 3n,
  minRetryExecutorXlm: 5,
  minRetryDailyXlm: 1,
});

const PRICE6 = 250_000n;
const PRICE7 = 2_500_000n;
const FLOAT_FLOOR_WEI = 5_000_000_000_000_000n;
const LZ_FEE_WEI = 1_854_820_293_091_423n;

function toBigInt(value) {
  if (typeof value === "bigint") return value;
  const text = String(value ?? "").trim();
  return /^\d+$/.test(text) ? BigInt(text) : null;
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function trimUnits(value, decimals, places) {
  const text = value.toString().padStart(decimals + 1, "0");
  const whole = text.slice(0, text.length - decimals);
  const frac = text.slice(text.length - decimals, text.length - decimals + places).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

/** Evaluate hosted health and demo state for low balances and low daily caps. */
export function evaluateJudgeReadiness(state, limits = {}) {
  const minRuns = toBigInt(limits.minDemoRuns ?? OPS_ALERT_LIMITS.minDemoRuns) ?? OPS_ALERT_LIMITS.minDemoRuns;
  const minExecutorXlm = toFiniteNumber(limits.minRetryExecutorXlm ?? OPS_ALERT_LIMITS.minRetryExecutorXlm) ?? 5;
  const minRetryDailyXlm = toFiniteNumber(limits.minRetryDailyXlm ?? OPS_ALERT_LIMITS.minRetryDailyXlm) ?? 1;
  const minRunsNumber = Number(minRuns);
  const issues = [];
  const metrics = { minDemoRuns: minRunsNumber };

  const health = state?.health && typeof state.health === "object" ? state.health : {};
  if (health.ok !== true) {
    const errors = Array.isArray(health.errors) ? health.errors.filter(Boolean).join(" | ") : "";
    issues.push({
      code: "health_not_ok",
      message: `Hosted health is not OK${errors ? `: ${errors.slice(0, 180)}` : "."}`,
    });
  }

  const floatWei = toBigInt(health.ethFloatWei);
  if (floatWei === null) {
    issues.push({ code: "missing_eth_float", message: "Router ETH float is missing from health state." });
  } else {
    const floatRuns = floatWei > FLOAT_FLOOR_WEI ? (floatWei - FLOAT_FLOOR_WEI) / LZ_FEE_WEI : 0n;
    metrics.ethFloat = trimUnits(floatWei, 18, 6);
    metrics.floatRuns = floatRuns.toString();
    if (floatRuns < minRuns) {
      issues.push({
        code: "low_eth_float",
        message: `Router ETH float covers ${floatRuns} demo run(s), below ${minRuns} (${metrics.ethFloat} ETH; floor 0.005 ETH).`,
      });
    }
  }

  const agentUsdc6 = toBigInt(health.agent?.usdc6);
  if (agentUsdc6 === null) {
    issues.push({ code: "missing_agent_usdc", message: "Demo agent USDC balance is missing from health state." });
  } else {
    const agentRuns = agentUsdc6 / PRICE6;
    metrics.agentUsdc = trimUnits(agentUsdc6, 6, 2);
    metrics.agentRuns = agentRuns.toString();
    if (agentRuns < minRuns) {
      issues.push({
        code: "low_agent_usdc",
        message: `Demo agent USDC covers ${agentRuns} demo run(s), below ${minRuns} (${metrics.agentUsdc} USDC).`,
      });
    }
  }

  const vault7 = toBigInt(health.vault7);
  if (vault7 === null) {
    issues.push({ code: "missing_vault_usdc", message: "Settlement vault USDC balance is missing from health state." });
  } else {
    const vaultRuns = vault7 / PRICE7;
    metrics.vaultUsdc = trimUnits(vault7, 7, 2);
    metrics.vaultRuns = vaultRuns.toString();
    if (vaultRuns < minRuns) {
      issues.push({
        code: "low_vault_usdc",
        message: `Settlement vault covers ${vaultRuns} demo run(s), below ${minRuns} (${metrics.vaultUsdc} USDC).`,
      });
    }
  }

  const executor = health.retryExecutor;
  if (!executor || executor.configured !== true) {
    issues.push({
      code: "retry_executor_unavailable",
      message: `Retry executor is not configured${executor?.error ? `: ${String(executor.error).slice(0, 160)}` : "."}`,
    });
  } else if (executor.error) {
    issues.push({
      code: "retry_executor_error",
      message: `Retry executor balance read failed: ${String(executor.error).slice(0, 160)}`,
    });
  } else {
    const xlm = toFiniteNumber(executor.xlm);
    metrics.retryExecutorXlm = xlm;
    if (xlm === null || xlm < minExecutorXlm || executor.low === true) {
      issues.push({
        code: "low_retry_executor",
        message: `Retry executor has ${xlm === null ? "unknown" : xlm} XLM, alert below ${minExecutorXlm} XLM.`,
      });
    }
  }

  const guard = health.retryGuard;
  if (guard && guard.configured === true) {
    const remaining = toFiniteNumber(guard.remainingSpendXlm);
    metrics.retryRemainingXlm = remaining;
    if (guard.ok !== true) {
      issues.push({
        code: "retry_guard_blocked",
        message: `Retry spend guard is blocked: ${guard.message ?? guard.reason ?? "unknown"}.`,
      });
    } else if (remaining !== null && remaining < minRetryDailyXlm) {
      issues.push({
        code: "low_retry_budget",
        message: `Retry daily spend budget has ${remaining} XLM left, below ${minRetryDailyXlm} XLM.`,
      });
    }
  }

  const demo = state?.demo && typeof state.demo === "object" ? state.demo : {};
  if (demo.enabled !== true) {
    issues.push({
      code: "demo_disabled",
      message: `Hosted demo is disabled: ${String(demo.reason ?? "unknown reason").slice(0, 180)}.`,
    });
  }
  const dailyRuns = toFiniteNumber(demo.dailyRuns);
  const dailyCap = toFiniteNumber(demo.dailyCap);
  if (dailyRuns === null || dailyCap === null) {
    issues.push({ code: "missing_demo_cap", message: "Hosted demo daily run counts are missing from state." });
  } else {
    const capLeft = Math.max(0, dailyCap - dailyRuns);
    metrics.dailyRuns = dailyRuns;
    metrics.dailyCap = dailyCap;
    metrics.capLeft = capLeft;
    if (capLeft < minRunsNumber) {
      issues.push({
        code: "low_demo_cap",
        message:
          capLeft === 0
            ? `Hosted demo daily cap is reached (${dailyRuns}/${dailyCap} used today); resets at 00:00 UTC.`
            : `Hosted demo daily cap has ${capLeft} of ${dailyCap} runs left today, below ${minRunsNumber}.`,
      });
    }
  }

  return { ok: issues.length === 0, issues, metrics };
}

/** Build the JSON payload posted to the ntfy topic for judge-readiness issues. */
export function buildJudgeAlertPayload(result, state, nowMs = Date.now()) {
  const issues = Array.isArray(result?.issues) ? result.issues : [];
  const lines = issues.map((issue) => `- ${issue.message}`).join("\n");
  return {
    event: "judge_readiness",
    generatedAt: new Date(nowMs).toISOString(),
    count: issues.length,
    issueCodes: issues.map((issue) => issue.code),
    issues,
    metrics: result?.metrics ?? {},
    fetchedAt: typeof state?.fetchedAt === "string" ? state.fetchedAt : null,
    text: `Passport 402: judge readiness alert\n${lines}`,
  };
}

/** Build the JSON payload posted for a failed GitHub Actions workflow. */
export function buildWorkflowFailurePayload(
  { workflow, conclusion, runUrl, branch, trigger, actor, runId } = {},
  nowMs = Date.now(),
  { test = false } = {},
) {
  const name = String(workflow || "unknown workflow").slice(0, 120);
  const result = String(conclusion || "unknown").slice(0, 60);
  const url = String(runUrl || "").slice(0, 400);
  const branchName = String(branch || "unknown").slice(0, 120);
  const payload = {
    event: "failed_workflow",
    generatedAt: new Date(nowMs).toISOString(),
    count: 1,
    workflow: name,
    conclusion: result,
    runUrl: url,
    branch: branchName,
    trigger: String(trigger || "").slice(0, 60),
    actor: String(actor || "").slice(0, 80),
    runId: runId ? String(runId) : null,
    text: `Passport 402: ${test ? "test failed-workflow alert" : "workflow failed"}\n${name} (${result}) on ${branchName}${url ? `\n${url}` : ""}`,
  };
  if (test) payload.test = true;
  return payload;
}

export function validWebhookUrl(raw) {
  try {
    const url = new URL(String(raw ?? "").trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function redactAlertSecrets(text, secrets = []) {
  let output = String(text ?? "");
  for (const secret of secrets) {
    const value = String(secret ?? "");
    if (value) output = output.split(value).join("[redacted]");
  }
  return output.replace(/\s+/g, " ").trim().slice(0, 300);
}

/** Post one alert JSON body. Errors never include the URL or authorization value. */
export async function sendOpsAlert({
  webhookUrl,
  webhookAuth,
  payload,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10_000,
}) {
  const webhook = validWebhookUrl(webhookUrl);
  if (!webhook) throw new Error("ALERT_WEBHOOK_URL is missing or is not a valid http(s) URL.");
  if (typeof fetchImpl !== "function") throw new Error("No fetch implementation available for alert delivery.");
  const auth = String(webhookAuth ?? "").trim();
  let response;
  try {
    response = await fetchImpl(webhook, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(auth ? { authorization: auth } : {}),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Alert delivery failed: ${redactAlertSecrets(message, [webhook, auth])}`);
  }
  if (!response.ok) {
    try {
      await response.body?.cancel?.();
    } catch {
      // Ignore body cancel errors.
    }
    throw new Error(`Alert webhook returned HTTP ${response.status}.`);
  }
  try {
    await response.body?.cancel?.();
  } catch {
    // Ignore body cancel errors.
  }
  return { status: response.status };
}
