/** Start the bounded background retry and missed-fill monitor in the Node server process only. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.MAINTENANCE_MODE === "1") return;
  if (process.env.BACKGROUND_RETRY !== "0") {
    const { startBackgroundRetry } = await import("./lib/background-retry");
    startBackgroundRetry();
  }
  // The monitor stays off until MISSED_FILL_WEBHOOK_URL is set.
  const { startMissedFillMonitor } = await import("./lib/missed-fill-monitor");
  startMissedFillMonitor();
}
