import { describe, expect, it } from "vitest";

// @ts-expect-error plain .mjs script has no type declarations
import { evaluateHealth, evaluateNtfyHealth } from "../health-watchdog.mjs";

const NOW = 1_800_000_000_000;
const NOW_SECONDS = NOW / 1000;

function health(overrides: Record<string, unknown> = {}) {
  return {
    missedFillMonitor: {
      enabled: true,
      intervalMs: 300_000,
      ageSeconds: 900,
      lastRun: {
        at: NOW_SECONDS - 120,
        atIso: new Date((NOW_SECONDS - 120) * 1000).toISOString(),
        ran: true,
        skipped: null,
        scanned: 51,
        missed: 0,
        alerted: 0,
        message: null,
        ...overrides,
      },
    },
  };
}

describe("health watchdog", () => {
  it("passes for an enabled monitor with a recent clean run", () => {
    expect(evaluateHealth(health(), NOW)).toEqual([]);
  });

  it("skips monitor checks during short planned maintenance", () => {
    expect(evaluateHealth({ maintenance: true, maintenanceSince: NOW_SECONDS - 3600 }, NOW)).toEqual([]);
  });

  it("fails when maintenance stays on too long or has no start time", () => {
    const old = evaluateHealth({ maintenance: true, maintenanceSince: NOW_SECONDS - 7 * 3600 }, NOW);
    expect(old.join(" ")).toContain("Maintenance mode has been on");
    expect(old.join(" ")).toContain("Turn off MAINTENANCE_MODE and redeploy");
    const custom = evaluateHealth(
      { maintenance: true, maintenanceSince: NOW_SECONDS - 3600 },
      NOW,
      undefined,
      1800,
    );
    expect(custom.join(" ")).toContain("limit 1800s");
    expect(evaluateHealth({ maintenance: true }, NOW).join(" ")).toContain("maintenanceSince");
    expect(
      evaluateHealth({ maintenance: true, maintenanceSince: NOW_SECONDS + 3600 }, NOW).join(" "),
    ).toContain("future");
  });

  it("fails when the monitor is disabled or has no run", () => {
    expect(evaluateHealth({ missedFillMonitor: { enabled: false, lastRun: null } }, NOW)).toEqual([
      "Missed-fill monitor is disabled (MISSED_FILL_WEBHOOK_URL is unset or blank).",
      "Missed-fill monitor has no recorded run yet.",
    ]);
  });

  it("fails for a skipped run, an error message or a stale run", () => {
    expect(evaluateHealth(health({ ran: false, skipped: "error" }), NOW).join(" ")).toContain("did not run");
    expect(evaluateHealth(health({ message: "Webhook returned HTTP 403." }), NOW).join(" ")).toContain("HTTP 403");
    const stale = evaluateHealth(health({ at: NOW_SECONDS - 1200 }), NOW);
    expect(stale.join(" ")).toContain("stale");
    expect(evaluateHealth(health(), NOW, 60).join(" ")).toContain("stale");
  });

  it("checks ntfy health status and body", () => {
    expect(evaluateNtfyHealth({ healthy: true, role: "active" }, 200)).toEqual([]);
    expect(evaluateNtfyHealth({ healthy: false }, 200)).toEqual([
      'ntfy health response is not healthy: {"healthy":false}',
    ]);
    expect(evaluateNtfyHealth(null, 502)).toEqual(["ntfy health HTTP status is 502."]);
  });
});
