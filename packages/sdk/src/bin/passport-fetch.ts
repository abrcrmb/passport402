#!/usr/bin/env node
/** passport-fetch CLI: pay a 402 Passport API from Arbitrum Sepolia and print the result. */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PassportTimeoutError, passportFetch, type PassportPayFn } from "../client.ts";
import { loadDeployment } from "../deployment.ts";
import type { Deployment, Hex } from "../types.ts";

const USAGE = `Usage: passport-fetch <url> [options]

Options:
  --key <0x...>     Arbitrum Sepolia testnet agent key (default: env AGENT_PRIVATE_KEY)
  --json            Print machine-readable JSON only
  --timeout <sec>   Max wait for Stellar settlement (default: 120)
  -h, --help        Show this help

The key is testnet-only. Never use a mainnet key.`;

export interface CliDeps {
  fetchImpl?: typeof fetch;
  pay?: PassportPayFn;
  env?: Record<string, string | undefined>;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  deployment?: Deployment;
  sleep?: (ms: number) => Promise<void>;
}

function defaultStdout(text: string): void {
  process.stdout.write(`${text}\n`);
}

function defaultStderr(text: string): void {
  process.stderr.write(`${text}\n`);
}

export async function runCli(argv: string[], deps: CliDeps = {}): Promise<number> {
  const out = deps.stdout ?? defaultStdout;
  const err = deps.stderr ?? defaultStderr;
  const env = deps.env ?? process.env;

  let url: string | undefined;
  let key: string | undefined;
  let json = false;
  let timeoutSeconds = 120;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--key") {
      key = argv[++i];
      if (!key) {
        err("--key needs a value.");
        return 1;
      }
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--timeout") {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value <= 0) {
        err("--timeout needs a positive number of seconds.");
        return 1;
      }
      timeoutSeconds = value;
    } else if (arg === "-h" || arg === "--help") {
      out(USAGE);
      return 0;
    } else if (arg.startsWith("-")) {
      err(`Unknown option: ${arg}`);
      return 1;
    } else if (!url) {
      url = arg;
    } else {
      err(`Unexpected argument: ${arg}`);
      return 1;
    }
  }

  if (!url) {
    err(USAGE);
    return 1;
  }

  let deployment: Deployment;
  try {
    deployment = deps.deployment ?? loadDeployment();
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }

  const agentKey = key ?? env.AGENT_PRIVATE_KEY;
  const onProgress = json
    ? undefined
    : (event: string, detail?: string) => {
        if (event === "challenged") out(`Invoice: ${detail ?? ""}`);
        else if (event === "paid") out(`Arbitrum tx: https://sepolia.arbiscan.io/tx/${detail ?? ""}`);
        else if (event === "pending") out("Waiting for LayerZero delivery and Stellar settlement...");
        else if (event === "served") out("Payment settled. Response:");
      };

  try {
    const result = await passportFetch(url, {
      privateKey: agentKey as Hex | undefined,
      timeoutSeconds,
      fetchImpl: deps.fetchImpl,
      pay: deps.pay,
      deployment,
      rpcUrl: env.ARBITRUM_RPC_URL,
      onProgress,
    });

    if (json) {
      out(
        JSON.stringify(
          {
            status: result.status,
            ok: result.ok,
            invoiceId: result.invoiceId ?? null,
            baseTx: result.baseTx ?? null,
            stellarTx: result.stellarTx ?? null,
            lzGuid: result.lzGuid ?? null,
            links: result.links,
            body: result.body,
          },
          null,
          2,
        ),
      );
      return result.status === 200 ? 0 : 1;
    }

    if (result.status === 200) {
      if (result.invoiceId) out(`Invoice: ${result.invoiceId}`);
      if (result.links.base) out(`Arbiscan: ${result.links.base}`);
      if (result.links.lzScan) out(`LayerZero Scan: ${result.links.lzScan}`);
      if (result.links.stellar) out(`Stellar Expert: ${result.links.stellar}`);
      if (result.links.receipt) out(`Receipt: ${result.links.receipt}`);
      if (typeof result.body === "string") out(result.text);
      else out(JSON.stringify(result.body, null, 2));
      return 0;
    }

    err(`Request failed with status ${result.status}.`);
    if (result.links.base) err(`Arbiscan: ${result.links.base}`);
    if (result.links.receipt) err(`Receipt: ${result.links.receipt}`);
    if (result.text) err(result.text);
    return 1;
  } catch (error) {
    if (error instanceof PassportTimeoutError) {
      err(error.message);
      if (error.links.receipt) err(`Receipt: ${error.links.receipt}`);
      if (error.links.base) err(`Arbiscan: ${error.links.base}`);
      return 1;
    }
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invokedPath && import.meta.url === invokedPath) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
