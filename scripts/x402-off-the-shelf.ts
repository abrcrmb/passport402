/**
 * Off-the-shelf x402 client demo (testnet only).
 *
 * Uses only the official `@x402/fetch` wrapper `wrapFetchWithPayment` with the
 * official `@x402/stellar` exact scheme. There is no custom signing code and no
 * Passport-specific code in the request path.
 *
 * Usage:
 *   X402_CLIENT_SECRET=S... npm run x402-wrapped -- <url> [--json]
 */
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";

const NETWORK = "stellar:testnet";

function argValue(name: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg === name) return args[i + 1];
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1);
  }
  return undefined;
}

function positionalUrl(): string | undefined {
  return process.argv.slice(2).find((arg) => !arg.startsWith("-"));
}

async function main(): Promise<void> {
  const url = positionalUrl();
  if (!url) throw new Error("Usage: npm run x402-wrapped -- <url> [--json]");
  const secret = argValue("--key") ?? process.env.X402_CLIENT_SECRET ?? process.env.STELLAR_PRIVATE_KEY;
  if (!secret) throw new Error("Set X402_CLIENT_SECRET (or --key) to a Stellar testnet secret.");
  const rpcUrl = argValue("--rpc-url") ?? process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";
  const json = process.argv.slice(2).includes("--json");

  const signer = createEd25519Signer(secret, NETWORK);
  const client = new x402Client().register("stellar:*", new ExactStellarScheme(signer, { url: rpcUrl }));
  const fetchWithPay = wrapFetchWithPayment(fetch, client);

  const startedAt = new Date();
  const response = await fetchWithPay(url, { method: "GET" });
  const finishedAt = new Date();
  const text = await response.text();
  const paymentResponse = response.headers.get("PAYMENT-RESPONSE");
  let settlement: unknown = null;
  if (paymentResponse) {
    try {
      settlement = JSON.parse(Buffer.from(paymentResponse, "base64").toString("utf8")) as unknown;
    } catch {
      settlement = null;
    }
  }
  let body: unknown = text;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    // keep raw text
  }
  const result = {
    client: "@x402/fetch wrapFetchWithPayment + @x402/stellar ExactStellarScheme",
    url,
    payer: signer.address,
    status: response.status,
    seconds: (finishedAt.getTime() - startedAt.getTime()) / 1000,
    paymentResponseHeader: paymentResponse,
    settlement,
    explorer:
      settlement && typeof settlement === "object" && typeof (settlement as { transaction?: unknown }).transaction === "string"
        ? `https://stellar.expert/explorer/testnet/tx/${(settlement as { transaction: string }).transaction}`
        : null,
    body,
  };
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(`Target: ${url}`);
    console.log(`Client address: ${signer.address}`);
    console.log(`Status: ${response.status} in ${result.seconds.toFixed(2)} s`);
    console.log(`Settlement: ${JSON.stringify(settlement)}`);
    console.log(text);
  }
  if (!response.ok) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
