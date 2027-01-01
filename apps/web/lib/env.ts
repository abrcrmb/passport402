/** Server env read once per request. Testnet only. Never returns secrets to callers. */

export function dataDir(): string {
  return process.env.DATA_DIR || "";
}

export function publicUrl(): string {
  return (process.env.PUBLIC_URL || "").replace(/\/$/, "");
}

export function demoDailyRuns(): number {
  const value = Number(process.env.DEMO_DAILY_RUNS || "100");
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 100;
}

export function demoIpDailyRuns(): number {
  const value = Number(process.env.DEMO_IP_DAILY_RUNS || "3");
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 3;
}

export function hostedDemoEnabled(): boolean {
  return process.env.HOSTED_DEMO === "1";
}

export function backgroundRetryEnabled(): boolean {
  return process.env.BACKGROUND_RETRY !== "0";
}

/** One switch for planned restores/cutovers: pause writes and timers, keep reads. */
export function maintenanceModeEnabled(): boolean {
  return process.env.MAINTENANCE_MODE === "1";
}
