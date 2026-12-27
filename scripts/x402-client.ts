/**
 * Standard x402 Stellar client demo (testnet only).
 *
 * Uses the official `@x402/fetch` + `@x402/stellar` packages to pay a standard
 * `exact` Stellar challenge. The seller verifies and settles the signed
 * Soroban USDC transfer through an x402 facilitator.
 *
 * Usage:
 *   X402_CLIENT_SECRET=S... npm run x402-fetch -- <url> [--json]
 *
 * The secret is a Stellar testnet account with XLM for nothing (the facilitator
 * sponsors fees) and test USDC. It is never printed. Testnet only.
 */
import { Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { x402Client, x402HTTPClient } from "@x402/fetch";
import { createEd25519Signer, getNetworkPassphrase } from "@x402/stellar";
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
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? "";
    if (arg.startsWith("-")) {
      if (!arg.includes("=") && ["--key", "--rpc-url"].includes(arg)) i += 1;
      continue;
    }
    return arg;
  }
  return undefined;
}

async function main(): Promise<void> {
  const url = positionalUrl();
  if (!url) throw new Error("Usage: npm run x402-fetch -- <url> [--key S...] [--rpc-url <url>] [--json]");
  const secret = argValue("--key") ?? process.env.X402_CLIENT_SECRET ?? process.env.STELLAR_PRIVATE_KEY;
  if (!secret) {
    throw new Error("Set X402_CLIENT_SECRET (or STELLAR_PRIVATE_KEY / --key) to a Stellar testnet secret.");
  }
  const rpcUrl = argValue("--rpc-url") ?? process.env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";
  const json = process.argv.slice(2).includes("--json");

  const signer = createEd25519Signer(secret, NETWORK);
  const client = new x402Client().register("stellar:*", new ExactStellarScheme(signer, { url: rpcUrl }));
  const httpClient = new x402HTTPClient(client);

  const firstTry = await fetch(url, { method: "GET" });
  if (firstTry.status !== 402) {
    const text = await firstTry.text();
    throw new Error(`Expected HTTP 402 from ${url}, got ${firstTry.status}: ${text.slice(0, 300)}`);
  }
  const paymentRequired = httpClient.getPaymentRequiredResponse((name) => firstTry.headers.get(name));
  let paymentPayload = await client.createPaymentPayload(paymentRequired);
  const networkPassphrase = getNetworkPassphrase(NETWORK);
  const rawTransaction = paymentPayload.payload.transaction;
  if (typeof rawTransaction !== "string") throw new Error("x402 client returned no transaction XDR.");
  const tx = new Transaction(rawTransaction, networkPassphrase);
  // stellar-sdk exposes transaction fields as either methods or plain objects depending on version.
  const unwrap = (value: unknown): any => (typeof value === "function" ? (value as () => unknown)() : value);
  const envelope = unwrap(tx.toEnvelope());
  const v1 = unwrap(envelope?.v1);
  const txBody = unwrap(v1?.tx);
  const ext = unwrap(txBody?.ext);
  const sorobanData = unwrap(ext?.sorobanData ?? ext?.soroban_data);
  if (sorobanData) {
    // Keep the client fee bid at 1 stroop; the facilitator controls settlement fees.
    paymentPayload = {
      ...paymentPayload,
      payload: {
        ...paymentPayload.payload,
        transaction: TransactionBuilder.cloneFrom(tx, {
          fee: "1",
          sorobanData: sorobanData as never,
          networkPassphrase,
        })
          .build()
          .toXDR(),
      },
    };
  }
  const paymentHeaders = httpClient.encodePaymentSignatureHeader(paymentPayload);
  const paymentSignatureHeader =
    (paymentHeaders as Record<string, string>)["PAYMENT-SIGNATURE"] ??
    Object.values(paymentHeaders as Record<string, string>)[0] ??
    null;
  const paidResponse = await fetch(url, { method: "GET", headers: paymentHeaders });
  const text = await paidResponse.text();
  const paymentResponseHeader = paidResponse.headers.get("PAYMENT-RESPONSE");
  let settlement: unknown = null;
  try {
    settlement = httpClient.getPaymentSettleResponse((name) => paidResponse.headers.get(name));
  } catch {
    settlement = null;
  }
  const settledTx =
    settlement && typeof settlement === "object" && typeof (settlement as { transaction?: unknown }).transaction === "string"
      ? (settlement as { transaction: string }).transaction
      : null;

  if (json) {
    let body: unknown = text;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      // keep the raw text
    }
    console.log(
      JSON.stringify(
        {
          url,
          payer: signer.address,
          status: paidResponse.status,
          paymentRequired: {
            x402Version: paymentRequired.x402Version,
            accepts: paymentRequired.accepts,
          },
          paymentSignatureHeader,
          paymentResponseHeader,
          settlement,
          explorer: settledTx ? `https://stellar.expert/explorer/testnet/tx/${settledTx}` : null,
          body,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`Target: ${url}`);
    console.log(`Client address: ${signer.address}`);
    console.log(`Status: ${paidResponse.status}`);
    console.log(`Settlement: ${JSON.stringify(settlement)}`);
    console.log(text);
  }
  if (!paidResponse.ok) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
