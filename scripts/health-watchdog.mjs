#!/usr/bin/env node
/**
 * External missed-fill monitor watchdog. No dependencies.
 *
 * Reads the public /api/health endpoint and fails when the monitor is off,
 * has not run recently, skipped, or recorded an error. It can also check the
 * private ntfy server health endpoint. Run from a scheduled GitHub Actions
 * workflow so a silent monitor or dead alert server creates a visible failure.
 */

const DEFAULT_HEALTH_URL = "https://passport402.up.railway.app/api/health";
const DEFAULT_MAX_AGE_SECONDS = 900;
const DEFAULT_MAX_MAINTENANCE_HOURS = 6;

function finiteNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Pure check of a health JSON body. Returns a list of human-readable errors. */
export function evaluateHealth(health, nowMs = Date.now(), maxAgeSeconds, maxMaintenanceSeconds) {
  const errors = [];
  if (!health || typeof health !== "object") return ["Health response is not a JSON object."];
  if (health.maintenance === true) {
    const since = finiteNumber(health.maintenanceSince);
    if (since === null) {
      errors.push("Maintenance mode is on but maintenanceSince is missing or invalid.");
      return errors;
    }
    const limit =
      finiteNumber(maxMaintenanceSeconds) ?? DEFAULT_MAX_MAINTENANCE_HOURS * 3600;
    const ageSeconds = Math.floor(nowMs / 1000) - since;
    if (ageSeconds < -300) {
      errors.push(`Maintenance mode start time is in the future (${ageSeconds}s).`);
    } else if (ageSeconds > limit) {
      errors.push(
        `Maintenance mode has been on for ${ageSeconds}s (limit ${limit}s). Turn off MAINTENANCE_MODE and redeploy.`,
      );
    }
    return errors;
  }
  const monitor = health.missedFillMonitor;
  if (!monitor || typeof monitor !== "object") return ["Health response has no missedFillMonitor."];
  if (monitor.enabled !== true) errors.push("Missed-fill monitor is disabled (MISSED_FILL_WEBHOOK_URL is unset or blank).");
  const lastRun = monitor.lastRun;
  if (!lastRun || typeof lastRun !== "object") {
    errors.push("Missed-fill monitor has no recorded run yet.");
    return errors;
  }
  if (lastRun.ran !== true) {
    errors.push(`Last missed-fill run did not run (skipped: ${String(lastRun.skipped ?? "unknown")}).`);
  }
  if (lastRun.skipped !== null && lastRun.skipped !== undefined) {
    errors.push(`Last missed-fill run skipped: ${String(lastRun.skipped)}.`);
  }
  if (lastRun.message !== null && lastRun.message !== undefined) {
    errors.push(`Last missed-fill run recorded an error: ${String(lastRun.message)}`);
  }
  const at = finiteNumber(lastRun.at);
  const intervalSeconds = Math.max(30, Math.ceil((finiteNumber(monitor.intervalMs) ?? 300_000) / 1000));
  const limit =
    finiteNumber(maxAgeSeconds) ?? Math.max(DEFAULT_MAX_AGE_SECONDS, intervalSeconds * 2 + 120);
  if (at === null) {
    errors.push("Last missed-fill run has no valid timestamp.");
  } else {
    const ageSeconds = Math.floor(nowMs / 1000) - at;
    if (ageSeconds > limit) {
      errors.push(`Last missed-fill run is stale: ${ageSeconds}s old (limit ${limit}s).`);
    }
    if (ageSeconds < -300) {
      errors.push(`Last missed-fill run timestamp is in the future (${ageSeconds}s).`);
    }
  }
  return errors;
}

/** Pure check of the ntfy /v1/health JSON body. */
export function evaluateNtfyHealth(body, status) {
  if (status !== 200) return [`ntfy health HTTP status is ${status}.`];
  if (!body || typeof body !== "object") return ["ntfy health response is not a JSON object."];
  if (body.healthy !== true) return [`ntfy health response is not healthy: ${JSON.stringify(body).slice(0, 200)}`];
  return [];
}

async function fetchJson(url, fetchImpl, timeoutMs) {
  const response = await fetchImpl(url, {
    headers: { accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { response, body };
}

export async function runWatchdog(options = {}) {
  const healthUrl = options.healthUrl || process.env.HEALTH_URL || DEFAULT_HEALTH_URL;
  const ntfyHealthUrl = options.ntfyHealthUrl ?? process.env.NTFY_HEALTH_URL ?? "";
  const maxAgeSeconds = options.maxAgeSeconds ?? process.env.MAX_AGE_SECONDS;
  const maxMaintenanceHours = options.maxMaintenanceHours ?? process.env.MAINTENANCE_MAX_HOURS;
  const parsedMaintenanceHours = finiteNumber(maxMaintenanceHours);
  const maxMaintenanceSeconds =
    parsedMaintenanceHours === null ? undefined : parsedMaintenanceHours * 3600;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const nowMs = options.nowMs ?? Date.now();
  const errors = [];
  let monitor = null;
  try {
    const { response, body } = await fetchJson(healthUrl, fetchImpl, 15_000);
    if (response.status !== 200) {
      errors.push(`Health endpoint returned HTTP ${response.status}.`);
    } else {
      errors.push(...evaluateHealth(body, nowMs, maxAgeSeconds, maxMaintenanceSeconds));
      monitor = body?.missedFillMonitor ?? null;
    }
  } catch (error) {
    errors.push(`Health request failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (ntfyHealthUrl) {
    try {
      const { response, body } = await fetchJson(ntfyHealthUrl, fetchImpl, 15_000);
      errors.push(...evaluateNtfyHealth(body, response.status));
    } catch (error) {
      errors.push(`ntfy health request failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    monitor,
    ntfyChecked: Boolean(ntfyHealthUrl),
  };
}

async function main() {
  const args = process.argv.slice(2);
  function arg(name) {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  }
  const result = await runWatchdog({
    healthUrl: arg("--health-url") || process.env.HEALTH_URL || DEFAULT_HEALTH_URL,
    ntfyHealthUrl: arg("--ntfy-health-url") ?? process.env.NTFY_HEALTH_URL ?? "",
    maxAgeSeconds: arg("--max-age-seconds") ?? process.env.MAX_AGE_SECONDS,
    maxMaintenanceHours: arg("--maintenance-max-hours") ?? process.env.MAINTENANCE_MAX_HOURS,
  });
  if (!result.ok) {
    for (const error of result.errors) console.error(`[watchdog] FAIL: ${error}`);
    process.exitCode = 1;
    return;
  }
  const lastRun = result.monitor?.lastRun;
  console.log(
    `[watchdog] OK: monitor enabled, last run ${lastRun?.atIso ?? "unknown"} (scanned ${lastRun?.scanned ?? 0}, missed ${lastRun?.missed ?? 0}, alerted ${lastRun?.alerted ?? 0})${result.ntfyChecked ? ", ntfy healthy" : ""}.`,
  );
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((error) => {
    console.error(`[watchdog] FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
