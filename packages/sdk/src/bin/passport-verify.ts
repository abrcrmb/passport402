#!/usr/bin/env node
/** passport-verify CLI: check an invoice directly on Stellar. No database, no key, no wallet. */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadDeployment } from "../deployment.ts";
import {
  createStellarReader,
  verifyInvoiceOnChain,
  type InvoiceVerification,
  type StellarReader,
} from "../stellar.ts";
import type { Deployment } from "../types.ts";

const USAGE = `Usage: passport-verify <invoiceId> [options]

Checks PassportSettlement.is_paid(invoiceId) and get_payment(invoiceId) on
Stellar testnet RPC. No database, no key, no wallet.

Options:
  --json              Print machine-readable JSON only
  --rpc-url <url>     Stellar testnet RPC URL (default: env STELLAR_RPC_URL or deployment)
  --settlement <id>   Settlement contract ID (default: deployment)
  -h, --help          Show this help

Exit code 0 when the invoice is paid on Stellar, 1 otherwise.`;

export interface VerifyCliDeps {
  reader?: Pick<StellarReader, "isPaid" | "getPayment" | "settlementTx">;
  deployment?: Deployment;
  env?: Record<string, string | undefined>;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}

function defaultStdout(text: string): void {
  process.stdout.write(`${text}\n`);
}

function defaultStderr(text: string): void {
  process.stderr.write(`${text}\n`);
}

function formatAmount7(value: bigint): string {
  const whole = value / 10_000_000n;
  const frac = (value % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

function isoTime(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString();
}

function jsonResult(verification: InvoiceVerification, links: { contract: string; settlementTx: string | null }) {
  return {
    invoiceId: verification.invoiceId,
    network: verification.network,
    settlement: verification.settlement,
    checkedAt: verification.checkedAt,
    isPaid: verification.isPaid,
    paid: verification.paid,
    payment: verification.payment
      ? {
          invoiceId: verification.payment.invoiceId,
          seller: verification.payment.seller,
          amount7: verification.payment.amount7.toString(),
          payer: verification.payment.payer,
          settledAt: verification.payment.settledAt,
        }
      : null,
    settlementTx: verification.settlementTx,
    links,
  };
}

export async function runVerifyCli(argv: string[], deps: VerifyCliDeps = {}): Promise<number> {
  const out = deps.stdout ?? defaultStdout;
  const err = deps.stderr ?? defaultStderr;
  const env = deps.env ?? process.env;

  let invoiceId: string | undefined;
  let json = false;
  let rpcUrlArg: string | undefined;
  let settlementArg: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--json") {
      json = true;
    } else if (arg === "--rpc-url") {
      rpcUrlArg = argv[++i];
      if (!rpcUrlArg) {
        err("--rpc-url needs a value.");
        return 1;
      }
    } else if (arg === "--settlement") {
      settlementArg = argv[++i];
      if (!settlementArg) {
        err("--settlement needs a value.");
        return 1;
      }
    } else if (arg === "-h" || arg === "--help") {
      out(USAGE);
      return 0;
    } else if (arg.startsWith("-")) {
      err(`Unknown option: ${arg}`);
      return 1;
    } else if (!invoiceId) {
      invoiceId = arg;
    } else {
      err(`Unexpected argument: ${arg}`);
      return 1;
    }
  }

  if (!invoiceId) {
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

  const settlement = settlementArg ?? deployment.stellar.settlement;
  const rpcUrl = rpcUrlArg ?? env.STELLAR_RPC_URL ?? deployment.stellar.rpcUrl;
  const reader =
    deps.reader ??
    createStellarReader({
      rpcUrl,
      networkPassphrase: deployment.stellar.networkPassphrase,
      settlement,
      usdcSac: deployment.stellar.usdcSac,
      sourceAddress: deployment.stellar.seller,
    });

  let verification: InvoiceVerification;
  try {
    verification = await verifyInvoiceOnChain(invoiceId, reader, { settlement });
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }

  const links = {
    contract: `https://stellar.expert/explorer/testnet/contract/${settlement}`,
    settlementTx: verification.settlementTx
      ? `https://stellar.expert/explorer/testnet/tx/${verification.settlementTx}`
      : null,
  };

  if (json) {
    out(JSON.stringify(jsonResult(verification, links), null, 2));
    return verification.paid ? 0 : 1;
  }

  out(`Invoice: ${verification.invoiceId}`);
  out(`Network: ${verification.network}`);
  out(`Settlement: ${settlement}`);
  out(`is_paid: ${verification.isPaid}`);
  if (verification.paid && verification.payment) {
    out("Status: paid on Stellar");
    out(`Seller: ${verification.payment.seller}`);
    out(
      `Amount: ${formatAmount7(verification.payment.amount7)} USDC (${verification.payment.amount7.toString()} raw, 7 decimals)`,
    );
    out(`Payer: ${verification.payment.payer}`);
    out(`Settled at: ${isoTime(verification.payment.settledAt)}`);
  } else if (verification.isPaid) {
    out("Status: not confirmed (is_paid is true, but get_payment returned no record)");
  } else {
    out("Status: not paid on Stellar");
    out("No payment record returned by get_payment(invoiceId).");
  }
  out(`Settlement tx: ${links.settlementTx ?? "not found in recent contract events"}`);
  out(`Stellar contract: ${links.contract}`);
  return verification.paid ? 0 : 1;
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invokedPath && import.meta.url === invokedPath) {
  void runVerifyCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
