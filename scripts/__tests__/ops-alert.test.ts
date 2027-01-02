import { describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs helper has no type declarations
import {
  buildJudgeAlertPayload,
  buildWorkflowFailurePayload,
  evaluateJudgeReadiness,
  redactAlertSecrets,
  sendOpsAlert,
} from "../lib/ops-alert.mjs";

function healthyState() {
  return {
    fetchedAt: "2027-01-01T10:04:11.791Z",
    health: {
      ok: true,
      errors: [],
      ethFloatWei: "305703862005201115",
      vault7: "197500000",
      agent: { usdc6: "5500000" },
      retryExecutor: { configured: true, xlm: "24.914", low: false, error: null },
      retryGuard: { configured: true, ok: true, remainingSpendXlm: "5", message: null },
    },
    demo: { enabled: true, reason: null, dailyRuns: 1, dailyCap: 13 },
  };
}

describe("judge-readiness alert evaluation", () => {
  it("passes for healthy balances and daily cap", () => {
    const result = evaluateJudgeReadiness(healthyState());
    expect(result.issues).toEqual([]);
    expect(result.metrics.capLeft).toBe(12);
    expect(result.metrics.agentRuns).toBe("22");
    expect(result.metrics.vaultRuns).toBe("79");
    expect(result.metrics.floatRuns).toBe("162");
  });

  it("flags low balances, low retry executor, blocked guard and low cap", () => {
    const state = healthyState();
    state.health.ok = false;
    state.health.errors = ["vaultRead failed"];
    state.health.ethFloatWei = "5000000000000000";
    state.health.vault7 = "5000000";
    state.health.agent.usdc6 = "500000";
    state.health.retryExecutor.xlm = "4.9";
    state.health.retryGuard = {
      configured: true,
      ok: false,
      remainingSpendXlm: "0",
      message: "low balance",
    };
    state.demo.dailyRuns = 13;
    const result = evaluateJudgeReadiness(state);
    const codes = result.issues.map((issue: { code: string }) => issue.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "health_not_ok",
        "low_eth_float",
        "low_agent_usdc",
        "low_vault_usdc",
        "low_retry_executor",
        "retry_guard_blocked",
        "low_demo_cap",
      ]),
    );
    const payload = buildJudgeAlertPayload(result, state, Date.parse("2027-01-01T10:00:00Z"));
    expect(payload.event).toBe("judge_readiness");
    expect(payload.count).toBe(result.issues.length);
    expect(payload.text).toContain("daily cap is reached");
    expect(JSON.stringify(payload)).not.toContain("ALERT_WEBHOOK");
  });

  it("flags a retry daily budget that is too low", () => {
    const state = healthyState();
    state.health.retryGuard.remainingSpendXlm = "0.5";
    const result = evaluateJudgeReadiness(state);
    expect(result.issues.map((issue: { code: string }) => issue.code)).toContain("low_retry_budget");
  });
});

describe("failed-workflow alert and delivery", () => {
  it("builds a workflow failure payload without secrets", () => {
    const payload = buildWorkflowFailurePayload(
      {
        workflow: "Postgres backup",
        conclusion: "failure",
        runUrl: "https://github.com/waypoint-works/passport402/actions/runs/123",
        branch: "main",
        trigger: "schedule",
        actor: "github-actions[bot]",
        runId: 123,
      },
      Date.parse("2027-01-01T10:00:00Z"),
    );
    expect(payload.event).toBe("failed_workflow");
    expect(payload.workflow).toBe("Postgres backup");
    expect(payload.text).toContain("workflow failed");
    expect(payload.runUrl).toContain("/actions/runs/123");
  });

  it("posts JSON with auth and redacts URL and token on failure", async () => {
    const webhook = "https://alerts.example.invalid/private-topic";
    const auth = "Bearer tk_secret_test";
    let seen: { url: string; init: { headers: Record<string, string>; body: string } } | null = null;
    const fetchImpl = async (url: string, init: { headers: Record<string, string>; body: string }) => {
      seen = { url, init };
      return { ok: true, status: 200, body: { cancel: async () => undefined } };
    };
    const result = await sendOpsAlert({
      webhookUrl: webhook,
      webhookAuth: auth,
      payload: { event: "judge_readiness", text: "test" },
      fetchImpl,
    });
    expect(result.status).toBe(200);
    expect(seen?.url).toBe(webhook);
    expect(seen?.init.headers.authorization).toBe(auth);
    expect(JSON.parse(seen?.init.body ?? "{}").event).toBe("judge_readiness");

    const failing = async (url: string) => {
      throw new Error(`request to ${url} failed with ${auth}`);
    };
    await expect(
      sendOpsAlert({ webhookUrl: webhook, webhookAuth: auth, payload: {}, fetchImpl: failing }),
    ).rejects.toThrow(/Alert delivery failed/);
    await expect(
      sendOpsAlert({ webhookUrl: webhook, webhookAuth: auth, payload: {}, fetchImpl: failing }),
    ).rejects.not.toThrow("tk_secret_test");
    expect(redactAlertSecrets(`bad ${auth} at ${webhook}`, [webhook, auth])).not.toContain("tk_secret_test");
  });
});
