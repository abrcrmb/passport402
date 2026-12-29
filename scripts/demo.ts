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
import { parseEnv } from "node:util";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const inherited = new Set(Object.keys(process.env));

const loaded: string[] = [];
const fileEnv: Record<string, string> = {};
for (const name of [".env", ".env.local"]) {
  const path = resolve(root, name);
  if (!existsSync(path)) continue;
  loaded.push(name);
  Object.assign(fileEnv, parseEnv(readFileSync(path, "utf8")));
}
for (const [key, value] of Object.entries(fileEnv)) {
  if (!inherited.has(key)) process.env[key] = value;
}

const port = process.env.PORT || "3000";
process.env.PORT = port;
process.env.PUBLIC_URL ||= `http://localhost:${port}`;

const hasDemoAgent = /^0x[0-9a-fA-F]{64}$/.test(process.env.DEMO_AGENT_PRIVATE_KEY ?? "");

console.log("Passport 402 local demo (testnet only, test USDC).");
console.log(`Env files: ${loaded.length ? loaded.join(", ") : "none"} (values not printed)`);
console.log(`Local URL: http://localhost:${port}`);
console.log("Hosted demo (no keys needed): https://passport402.up.railway.app");
if (hasDemoAgent) {
  console.log("Demo button: enabled locally (DEMO_AGENT_PRIVATE_KEY is set); each click makes a real testnet payment.");
} else {
  console.log("Demo button: disabled locally (DEMO_AGENT_PRIVATE_KEY is not set).");
  console.log("The dashboard and free 402 challenges work. Set the testnet key in .env or .env.local for paid local runs.");
}
console.log("Press Ctrl+C to stop.");

const isWindows = process.platform === "win32";
const child = spawn(isWindows ? "npm.cmd" : "npm", ["run", "dev", "-w", "web"], {
  cwd: root,
  env: process.env,
  stdio: "inherit",
  detached: !isWindows,
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    try {
      // Stop the whole child group (npm, sh and the Next server), not only npm.
      if (!isWindows && child.pid) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      // The child already exited.
    }
  });
}

child.on("error", (error) => {
  console.error(`Failed to start the web app: ${error.message}`);
  process.exit(1);
});

child.on("exit", (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
