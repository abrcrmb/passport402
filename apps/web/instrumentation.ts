/** Start the bounded background retry in the Node server process only. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.BACKGROUND_RETRY === "0") return;
  const { startBackgroundRetry } = await import("./lib/background-retry");
  startBackgroundRetry();
}
