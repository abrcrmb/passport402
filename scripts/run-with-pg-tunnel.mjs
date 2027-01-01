#!/usr/bin/env node
/**
 * Run a command with DATABASE_URL set from a local Railway SSH tunnel.
 *
 * Starts `railway connect <service> --tunnel-only --ssh`, reads the local
 * connection URL from a mode-600 log file, runs the command with that URL in
 * DATABASE_URL, then stops the tunnel and deletes the log file. It never
 * prints the database URL or password.
 *
 * Usage:
 *   RAILWAY_API_TOKEN=... RAILWAY_PROJECT_ID=... RAILWAY_ENVIRONMENT_ID=... \
 *     node scripts/run-with-pg-tunnel.mjs -- npm run pg:offsite-backup
 */

import { spawn } from "node:child_process";
import { mkdtempSync, openSync, closeSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function normalizeTunnelUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    throw new Error("Railway tunnel returned an invalid database URL.");
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("Railway tunnel URL is not a Postgres URL.");
  }
  if (!LOCAL_HOSTS.has(url.hostname)) {
    throw new Error("Railway tunnel URL does not point to the local machine.");
  }
  if (!/^\d+$/.test(url.port)) {
    throw new Error("Railway tunnel URL has no valid local port.");
  }
  return url.toString();
}

/** Extract the local Postgres URL from `railway connect --tunnel-only` output. */
export function parseTunnelConnection(text) {
  const urlMatch = /^\s*URL:\s+(postgres(?:ql)?:\/\/\S+)\s*$/im.exec(String(text ?? ""));
  if (urlMatch) return normalizeTunnelUrl(urlMatch[1]);

  const field = (name) => {
    const match = new RegExp(`^\\s*${name}:\\s*(.*?)\\s*$`, "im").exec(String(text ?? ""));
    return match ? match[1] : "";
  };
  const host = field("Host");
  const port = field("Port");
  const user = field("User");
  const password = field("Password");
  const database = field("Database");
  if (!host || !port || !user || !database) {
    throw new Error("Railway tunnel output does not contain connection details.");
  }
  const url = new URL("postgres://localhost");
  url.hostname = host;
  url.port = port;
  url.username = user;
  url.password = password;
  url.pathname = `/${database}`;
  return normalizeTunnelUrl(url.toString());
}

function killProcessTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, "SIGTERM");
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    // The process may have exited already.
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForTunnel(logPath, child, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "Railway tunnel output does not contain connection details.";
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Railway tunnel exited before it was ready (exit ${child.exitCode}).`);
    }
    let text = "";
    try {
      text = readFileSync(logPath, "utf8");
    } catch {
      text = "";
    }
    if (text.trim()) {
      try {
        return parseTunnelConnection(text);
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    await sleep(200);
  }
  throw new Error(`Railway tunnel did not become ready: ${lastError}`);
}

function runCommand(command, args, env) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { env, stdio: "inherit" });
    child.on("error", (error) => resolve({ code: 1, error }));
    child.on("close", (code, signal) => resolve({ code: code ?? 1, signal }));
  });
}

export async function runWithPgTunnel(argv = process.argv.slice(2), env = process.env) {
  const separator = argv.indexOf("--");
  const command = separator >= 0 ? argv.slice(separator + 1) : argv;
  if (command.length === 0) {
    throw new Error("Usage: node scripts/run-with-pg-tunnel.mjs -- <command> [args...]");
  }
  const service = String(env.PG_BACKUP_SERVICE || "Postgres").trim();
  if (!/^[A-Za-z0-9._-]+$/.test(service)) throw new Error("PG_BACKUP_SERVICE is not valid.");
  const timeoutMs = Number(env.PG_TUNNEL_TIMEOUT_SECONDS || 90) * 1000;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 10_000) {
    throw new Error("PG_TUNNEL_TIMEOUT_SECONDS must be at least 10.");
  }

  const workdir = mkdtempSync(join(tmpdir(), "passport402-pg-tunnel-"));
  const logPath = join(workdir, "connect.log");
  let tunnel = null;
  try {
    const logFd = openSync(logPath, "wx", 0o600);
    tunnel = spawn(
      "npx",
      ["-y", "@railway/cli@5.91.2", "connect", service, "--tunnel-only", "--ssh"],
      {
        env,
        stdio: ["ignore", logFd, logFd],
        detached: process.platform !== "win32",
      },
    );
    closeSync(logFd);
    const url = await waitForTunnel(logPath, tunnel, timeoutMs);
    console.log(`[pg-tunnel] Tunnel ready for service ${service}. Running command.`);
    const result = await runCommand(command[0], command.slice(1), { ...env, DATABASE_URL: url });
    if (result.error) throw new Error(`Command failed to start: ${result.error.message}`);
    if (result.signal) throw new Error(`Command stopped by signal ${result.signal}.`);
    return result.code;
  } finally {
    killProcessTree(tunnel);
    rmSync(workdir, { recursive: true, force: true });
  }
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log("Usage: node scripts/run-with-pg-tunnel.mjs -- <command> [args...]");
    console.log("Starts a Railway SSH tunnel to the Postgres service and sets DATABASE_URL for the command.");
    return;
  }
  try {
    process.exitCode = await runWithPgTunnel();
  } catch (error) {
    console.error(`[pg-tunnel] FAIL: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await main();
}
