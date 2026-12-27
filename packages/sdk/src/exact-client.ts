/**
 * Standard x402 Stellar `exact` client payer.
 *
 * Uses the official `@x402/fetch` and `@x402/stellar` packages. The seller
 * receives USDC directly on Stellar through the x402 facilitator, so there is
 * no Arbitrum transaction and no LayerZero wait.
 */
import { Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { PAYMENT_RESPONSE_HEADER } from "./challenge.ts";

const DEFAULT_RPC_URL = "https://soroban-testnet.stellar.org";
const NETWORK = "stellar:testnet";

export interface ExactStellarSettlement {
  success?: boolean;
  transaction?: string;
  network?: string;
  payer?: string;
  [key: string]: unknown;
}

export interface ExactStellarPayResult {
  status: number;
  ok: boolean;
  body: unknown;
  text: string;
  paymentSignatureHeader: string;
  paymentResponseHeader: string | null;
  settlement: ExactStellarSettlement | null;
}

export type ExactStellarPayFn = (input: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit | null;
  paymentRequiredHeader: string;
  stellarSecret: string;
  fetchImpl?: typeof fetch;
  rpcUrl?: string;
}) => Promise<ExactStellarPayResult>;

/**
 * Sign a standard x402 Stellar exact payment for the given 402 challenge and
 * send it with PAYMENT-SIGNATURE. Returns the seller response and settlement.
 */
export const payExactStellar: ExactStellarPayFn = async (input) => {
  const { x402Client, x402HTTPClient } = await import("@x402/fetch");
  const { createEd25519Signer, getNetworkPassphrase } = await import("@x402/stellar");
  const { ExactStellarScheme } = await import("@x402/stellar/exact/client");

  const networkPassphrase = getNetworkPassphrase(NETWORK);
  const signer = createEd25519Signer(input.stellarSecret, NETWORK);
  const client = new x402Client().register(
    "stellar:*",
    new ExactStellarScheme(signer, { url: input.rpcUrl ?? DEFAULT_RPC_URL }),
  );
  const httpClient = new x402HTTPClient(client);
  const paymentRequired = httpClient.getPaymentRequiredResponse((name) =>
    name.toLowerCase() === "payment-required" ? input.paymentRequiredHeader : null,
  );
  let paymentPayload = await client.createPaymentPayload(paymentRequired);
  const rawTransaction = paymentPayload.payload.transaction;
  if (typeof rawTransaction !== "string") throw new Error("x402 client returned no transaction XDR.");
  const tx = new Transaction(rawTransaction, networkPassphrase);
  // stellar-sdk exposes transaction fields as methods or plain objects depending on version.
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
  const paymentHeaders = httpClient.encodePaymentSignatureHeader(paymentPayload) as Record<string, string>;
  const paymentSignatureHeader =
    paymentHeaders["PAYMENT-SIGNATURE"] ?? Object.values(paymentHeaders)[0] ?? "";
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  if (!fetchImpl) throw new Error("No fetch implementation available.");
  const headers = new Headers(input.headers ?? {});
  for (const [key, value] of Object.entries(paymentHeaders)) headers.set(key, value);
  const response = await fetchImpl(input.url, {
    method: input.method ?? "GET",
    headers,
    ...(input.body !== undefined ? { body: input.body } : {}),
  });
  const text = await response.text();
  const paymentResponseHeader = response.headers.get(PAYMENT_RESPONSE_HEADER);
  let settlement: ExactStellarSettlement | null = null;
  try {
    settlement = paymentResponseHeader
      ? httpClient.getPaymentSettleResponse((name) => response.headers.get(name))
      : null;
  } catch {
    settlement = null;
  }
  let body: unknown = text;
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("json") && text.length > 0) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = text;
    }
  }
  return {
    status: response.status,
    ok: response.ok,
    body,
    text,
    paymentSignatureHeader,
    paymentResponseHeader,
    settlement,
  };
};
