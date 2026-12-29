/**
 * Local one-command demo: start the Next.js app with env from the repo root.
 *
 * Loads `.env` and `.env.local` from the repo root when present (process env wins),
 * defaults PORT=3000 and PUBLIC_URL=http://localhost:3000, starts `npm run dev -w web`
 * and prints the URL. Testnet only. Never prints env values.
 *
 * Usage: npm run demo
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const inherited = new Set(Object.keys(process.env));

function loadEnvFile(path: string): boolean {
  if (!existsSync(path)) return false;
  const lines = readFileSync(path, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || inherited.has(key)) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
  return true;
}

const loaded = [".env", ".env.local"].filter((name) => loadEnvFile(resolve(root, name)));

const port = process.env.PORT || "3000";
process.env.PORT = port;
process.env.PUBLIC_URL = process.env.PUBLIC_URL || `http://localhost:${port}`;
if (!process.env.DATA_DIR) process.env.DATA_DIR = resolve(root, "data");

const url = `http://localhost:${port}`;
const hasDemoAgent = /^0x[0-9a-fA-F]{64}$/.test(process.env.DEMO_AGENT_PRIVATE_KEY || "");

console.log("Passport 402 local demo (testnet only: Arbitrum Sepolia + Stellar testnet, test USDC).");
console.log(`Env files: ${loaded.length ? loaded.join(", ") : "none"} (values not printed)`);
console.log(`Local URL: ${url}`);
console.log(`Hosted demo (no keys needed): https://passport402.up.railway.app`);
if (hasDemoAgent) {
  console.log("Demo button: enabled locally (DEMO_AGENT_PRIVATE_KEY is set). It makes a real testnet payment per click.");
} else {
  console.log("Demo button: disabled locally because DEMO_AGENT_PRIVATE_KEY is not set.");
  console.log("The dashboard and free 402 challenges work. Set the testnet key in .env or .env.local to run paid calls locally,");
  console.log("or use the hosted demo at https://passport402.up.railway.app with no keys.");
}
console.log("Press Ctrl+C to stop.");

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const child = spawn(npm, ["run", "dev", "-w", "web"], {
  cwd: root,
  env: process.env,
  stdio: "inherit",
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}

child.on("error", (error) => {
  console.error(`Failed to start the web app: ${error.message}`);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
