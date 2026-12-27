#!/usr/bin/env node
/** passport-fetch CLI: pay a 402 Passport API from Arbitrum Sepolia and print the result. */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseUsdc6 } from "../challenge.ts";
import { PassportTimeoutError, passportFetch, type PassportPayFn, type PassportSpendLimits } from "../client.ts";
import { loadDeployment } from "../deployment.ts";
import type { ExactStellarPayFn } from "../exact-client.ts";
import type { Deployment, Hex } from "../types.ts";

const USAGE = `Usage: passport-fetch <url> [options]

Options:
  --key <0x...>     Arbitrum Sepolia testnet agent key (default: env AGENT_PRIVATE_KEY)
  --stellar-key <S...>  Stellar testnet buyer key. When set, pays the standard x402
                    exact option on Stellar by default (default: env
                    STELLAR_BUYER_SECRET or X402_CLIENT_SECRET)
  --passport        Force the cross-chain passport option even with a Stellar key
  --json            Print machine-readable JSON only
  --timeout <sec>   Max wait for Stellar settlement (default: 120)
  --max-price <USDC>     Refuse challenges above this price (for example: 0.25)
  --seller <address>     Allow only this Stellar seller (G... or C...)
  --router <0x...>       Allow only this PassportRouter EVM address
  --daily-budget <USDC>  Max total spend per UTC day (resets at 00:00 UTC)
  --spend-file <path>    Daily spend ledger (default: ~/.passport402/buyer-spend.json)
  -h, --help        Show this help

Spend limit checks run before the client signs or pays. The key is testnet-only.
Never use a mainnet key.`;

export interface CliDeps {
  fetchImpl?: typeof fetch;
  pay?: PassportPayFn;
  payExact?: ExactStellarPayFn;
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
  let stellarKey: string | undefined;
  let forcePassport = false;
  let json = false;
  let timeoutSeconds = 120;
  let maxPrice6: bigint | undefined;
  let allowedSeller: string | undefined;
  let allowedRouter: string | undefined;
  let dailyBudget6: bigint | undefined;
  let spendFile: string | undefined;

  const parseUsdcOption = (name: string, value: string | undefined): bigint | undefined => {
    if (value === undefined || value === "") {
      err(`${name} needs a USDC amount like 0.25.`);
      return undefined;
    }
    try {
      return parseUsdc6(value);
    } catch (error) {
      err(error instanceof Error ? error.message : String(error));
      return undefined;
    }
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--key") {
      key = argv[++i];
      if (!key) {
        err("--key needs a value.");
        return 1;
      }
    } else if (arg === "--stellar-key") {
      stellarKey = argv[++i];
      if (!stellarKey) {
        err("--stellar-key needs a value.");
        return 1;
      }
    } else if (arg === "--passport") {
      forcePassport = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--timeout") {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value <= 0) {
        err("--timeout needs a positive number of seconds.");
        return 1;
      }
      timeoutSeconds = value;
    } else if (arg === "--max-price") {
      const parsed = parseUsdcOption("--max-price", argv[++i]);
      if (parsed === undefined) return 1;
      maxPrice6 = parsed;
    } else if (arg === "--seller" || arg === "--allowed-seller") {
      const value = argv[++i]?.trim();
      if (!value || !/^[GC][A-Z2-7]{55}$/.test(value)) {
        err(`${arg} needs a Stellar G... or C... address.`);
        return 1;
      }
      allowedSeller = value;
    } else if (arg === "--router" || arg === "--allowed-router") {
      const value = argv[++i]?.trim();
      if (!value || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
        err(`${arg} needs a 0x-prefixed 20-byte EVM address.`);
        return 1;
      }
      allowedRouter = value;
    } else if (arg === "--daily-budget") {
      const parsed = parseUsdcOption("--daily-budget", argv[++i]);
      if (parsed === undefined) return 1;
      dailyBudget6 = parsed;
    } else if (arg === "--spend-file") {
      const value = argv[++i]?.trim();
      if (!value) {
        err("--spend-file needs a file path.");
        return 1;
      }
      spendFile = value;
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
  const stellarBuyerKey = stellarKey ?? env.STELLAR_BUYER_SECRET ?? env.X402_CLIENT_SECRET;
  const hasSpendLimits =
    maxPrice6 !== undefined ||
    allowedSeller !== undefined ||
    allowedRouter !== undefined ||
    dailyBudget6 !== undefined;
  const spendLimits: PassportSpendLimits | undefined = hasSpendLimits
    ? {
        ...(maxPrice6 !== undefined ? { maxPrice6 } : {}),
        ...(allowedSeller !== undefined ? { allowedSeller } : {}),
        ...(allowedRouter !== undefined ? { allowedRouter } : {}),
        ...(dailyBudget6 !== undefined ? { dailyBudget6 } : {}),
        ...(spendFile !== undefined ? { spendFile } : {}),
      }
    : undefined;
  const onProgress = json
    ? undefined
    : (event: string, detail?: string) => {
        if (event === "challenged") {
          if (detail === "x402 exact") out("Payment option: standard x402 Stellar exact");
          else out(`Invoice: ${detail ?? ""}`);
        } else if (event === "paid") out(`Arbitrum tx: https://sepolia.arbiscan.io/tx/${detail ?? ""}`);
        else if (event === "paid-exact") out(`Stellar tx: https://stellar.expert/explorer/testnet/tx/${detail ?? ""}`);
        else if (event === "pending") out("Waiting for LayerZero delivery and Stellar settlement...");
        else if (event === "served") out("Payment settled. Response:");
      };

  try {
    const result = await passportFetch(url, {
      privateKey: agentKey as Hex | undefined,
      ...(stellarBuyerKey ? { stellarSecret: stellarBuyerKey, preferExact: !forcePassport } : {}),
      timeoutSeconds,
      fetchImpl: deps.fetchImpl,
      pay: deps.pay,
      payExact: deps.payExact,
      deployment,
      rpcUrl: env.ARBITRUM_RPC_URL,
      spendLimits,
      onProgress,
    });

    if (json) {
      out(
        JSON.stringify(
          {
            status: result.status,
            ok: result.ok,
            scheme: result.scheme ?? null,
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
