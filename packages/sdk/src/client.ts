/**
 * passport-fetch client: 402 -> approve + pay on Arbitrum Sepolia -> 202 poll -> 200.
 * The client holds no secrets except the caller's testnet agent key.
 */
import {
  ARBITRUM_SEPOLIA_NETWORK,
  PAYMENT_REQUIRED_HEADER,
  PAYMENT_SIGNATURE_HEADER,
  STELLAR_TESTNET_NETWORK,
  createProof,
  decodePaymentRequired,
  encodeProof,
  isExactStellarAccept,
  isPassportAccept,
  type PassportAccept,
} from "./challenge.ts";
import { loadDeployment } from "./deployment.ts";
import { payExactStellar, type ExactStellarPayFn } from "./exact-client.ts";
import { payForInvoice, quotePay } from "./evm.ts";
import { authorizeSpend, type PassportSpendLimits } from "./spend-limits.ts";
import { privateKeyToAccount, type Account } from "viem/accounts";
import type { Deployment, Hex } from "./types.ts";

export {
  PassportSpendLimitError,
  formatUsdc6,
  type PassportSpendLimits,
  type SpendLimitReason,
} from "./spend-limits.ts";

export interface PassportLinks {
  base?: string;
  lzScan?: string;
  stellar?: string;
  receipt?: string;
}

export interface PassportFetchResult<T = unknown> {
  status: number;
  ok: boolean;
  body: T | string | null;
  text: string;
  invoiceId?: string;
  baseTx?: string;
  stellarTx?: string;
  lzGuid?: string;
  links: PassportLinks;
  receiptUrl?: string;
  /** Payment option used: cross-chain `passport` or standard Stellar `exact`. */
  scheme?: "passport" | "exact";
}

export interface PassportPayInput {
  invoiceId: string;
  seller: string;
  amount6: bigint;
  router: string;
  usdc: string;
}

export type PassportPayFn = (input: PassportPayInput) => Promise<{ txHash: string }>;

export interface PassportFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit | null;
  /** Testnet agent private key used to pay USDC on Arbitrum. Not needed when `pay` or `account` is set. */
  privateKey?: Hex;
  /** Testnet EVM account, such as an AWS KMS-backed account. Not needed when `pay` is injected. */
  account?: Account;
  /**
   * Stellar testnet buyer secret. When set, the client pays the standard x402
   * `exact` option on Stellar by default (no Arbitrum tx, no LayerZero wait).
   */
  stellarSecret?: string;
  /** Use standard x402 Stellar `exact` when `stellarSecret` is set and offered. Default: true. */
  preferExact?: boolean;
  /** Injected exact payer for tests. Default: official @x402 client. */
  payExact?: ExactStellarPayFn;
  timeoutSeconds?: number;
  pollIntervalMs?: number;
  fetchImpl?: typeof fetch;
  pay?: PassportPayFn;
  deployment?: Deployment;
  rpcUrl?: string;
  /** Optional ETH sent with `pay` to cover the LayerZero fee. Zero uses the router float; "quote" reads quotePay before paying. */
  lzFeeWei?: bigint | "quote";
  /** Buyer-side guards checked before signing or paying. */
  spendLimits?: PassportSpendLimits;
  onProgress?: (event: string, detail?: string) => void;
}

export class PassportTimeoutError extends Error {
  readonly receiptUrl?: string;
  readonly invoiceId?: string;
  readonly baseTx?: string;
  readonly links: PassportLinks;

  constructor(message: string, info: { receiptUrl?: string; invoiceId?: string; baseTx?: string; links: PassportLinks }) {
    super(message);
    this.name = "PassportTimeoutError";
    this.receiptUrl = info.receiptUrl;
    this.invoiceId = info.invoiceId;
    this.baseTx = info.baseTx;
    this.links = info.links;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function buildLinks(baseTx?: string, stellarTx?: string, receiptUrl?: string): PassportLinks {
  return {
    ...(baseTx ? { base: `https://sepolia.arbiscan.io/tx/${baseTx}` } : {}),
    ...(baseTx ? { lzScan: `https://testnet.layerzeroscan.com/tx/${baseTx}` } : {}),
    ...(stellarTx ? { stellar: `https://stellar.expert/explorer/testnet/tx/${stellarTx}` } : {}),
    ...(receiptUrl ? { receipt: receiptUrl } : {}),
  };
}

async function readBody(response: Response): Promise<{ body: unknown; text: string }> {
  const text = await response.text();
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("json") && text.length > 0) {
    try {
      return { body: JSON.parse(text) as unknown, text };
    } catch {
      return { body: text, text };
    }
  }
  return { body: text, text };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export async function passportFetch<T = unknown>(
  url: string,
  options: PassportFetchOptions = {},
): Promise<PassportFetchResult<T>> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (!fetchImpl) throw new Error("No fetch implementation available.");
  const deployment = options.deployment ?? loadDeployment();
  const rpcUrl = options.rpcUrl ?? process.env.ARBITRUM_RPC_URL;
  const timeoutMs = (options.timeoutSeconds ?? 120) * 1000;
  const pollIntervalMs = options.pollIntervalMs ?? 2000;
  const method = options.method ?? "GET";
  const progress = options.onProgress ?? (() => {});

  async function doFetch(extraHeaders: Record<string, string> = {}, requestTimeoutMs = timeoutMs): Promise<Response> {
    const headers = new Headers(options.headers ?? {});
    for (const [key, value] of Object.entries(extraHeaders)) headers.set(key, value);
    return fetchImpl(url, {
      method,
      headers,
      ...(options.body !== undefined ? { body: options.body } : {}),
      signal: AbortSignal.timeout(Math.max(1_000, Math.floor(requestTimeoutMs))),
    });
  }

  const first = await doFetch();
  if (first.status !== 402) {
    const { body, text } = await readBody(first);
    return { status: first.status, ok: first.ok, body: body as T | string | null, text, links: {} };
  }

  const requiredHeader = first.headers.get(PAYMENT_REQUIRED_HEADER);
  const firstBody = asRecord((await readBody(first)).body);
  if (!requiredHeader) {
    throw new Error("402 response is missing the PAYMENT-REQUIRED header.");
  }
  const challenge = decodePaymentRequired(requiredHeader);
  const accept: PassportAccept | undefined = challenge.accepts.find(isPassportAccept);
  const exactAccept = challenge.accepts.find(isExactStellarAccept);

  // Standard x402 Stellar `exact` is the default when the buyer holds Stellar
  // testnet USDC and the seller offers it. Passport stays available for buyers
  // whose funds are on Arbitrum (no stellarSecret, or preferExact: false).
  if (options.stellarSecret && options.preferExact !== false && exactAccept) {
    if (exactAccept.network !== STELLAR_TESTNET_NETWORK) {
      throw new Error(`Unsupported network in exact challenge: ${exactAccept.network}.`);
    }
    if (exactAccept.asset !== deployment.stellar.usdcSac) {
      throw new Error("Challenge exact asset is not Stellar testnet USDC from deployments/testnet.json.");
    }
    const expectedSeller = accept?.extra.stellarSeller ?? deployment.stellar.seller;
    if (exactAccept.payTo !== expectedSeller) {
      throw new Error("Challenge exact payTo does not match the seller from the passport option or deployments/testnet.json.");
    }
    const amount7 = BigInt(exactAccept.amount);
    if (accept && amount7 !== BigInt(accept.extra.stellarAmount)) {
      throw new Error("Challenge exact amount does not match the passport amount.");
    }
    if (amount7 % 10n !== 0n) {
      throw new Error("Challenge exact amount is not a whole 6-decimal USDC amount.");
    }
    const spendAuthorization = await authorizeSpend({
      amount6: amount7 / 10n,
      seller: exactAccept.payTo,
      limits: options.spendLimits,
    });
    progress("challenged", "x402 exact");
    try {
      const exactPayer = options.payExact ?? payExactStellar;
      const exact = await exactPayer({
        url,
        method,
        headers: options.headers,
        body: options.body,
        paymentRequiredHeader: requiredHeader,
        stellarSecret: options.stellarSecret,
        fetchImpl,
        ...(rpcUrl ? { rpcUrl } : {}),
      });
      const stellarTx = exact.settlement?.transaction;
      if (stellarTx) progress("paid-exact", stellarTx);
      if (exact.status === 200) progress("served", exact.settlement?.payer ?? "exact");
      return {
        status: exact.status,
        ok: exact.ok,
        body: exact.body as T | string | null,
        text: exact.text,
        scheme: "exact",
        ...(stellarTx ? { stellarTx } : {}),
        links: buildLinks(undefined, stellarTx),
      };
    } catch (error) {
      await spendAuthorization.release().catch(() => {});
      throw error;
    }
  }

  if (!accept) {
    throw new Error("Challenge has no passport payment option.");
  }
  if (accept.network !== ARBITRUM_SEPOLIA_NETWORK) {
    throw new Error(`Unsupported network in challenge: ${accept.network}.`);
  }
  if (accept.asset.toLowerCase() !== deployment.arbitrumSepolia.usdc.toLowerCase()) {
    throw new Error("Challenge asset is not Arbitrum Sepolia USDC from deployments/testnet.json.");
  }
  if (accept.payTo.toLowerCase() !== deployment.arbitrumSepolia.router.toLowerCase()) {
    throw new Error("Challenge payTo is not the PassportRouter from deployments/testnet.json.");
  }

  let invoiceId = accept.extra.invoiceId;
  const seller = accept.extra.stellarSeller;
  const amount6 = BigInt(accept.amount);
  const spendAuthorization = await authorizeSpend({
    amount6,
    seller,
    router: accept.payTo,
    limits: options.spendLimits,
  });

  let receiptUrl = stringField(firstBody.receipt)
    ? new URL(stringField(firstBody.receipt) as string, url).toString()
    : undefined;
  let baseTx: string | undefined;
  let stellarTx: string | undefined;
  let lzGuid: string | undefined;
  let paid: { txHash: string };

  try {
    progress("challenged", invoiceId);

    let payFn = options.pay;
    if (!payFn) {
      if (!options.privateKey && !options.account) {
        throw new Error(
          "A testnet agent private key or account is required to pay. Pass --key, set AGENT_PRIVATE_KEY, or pass privateKey or account to passportFetch.",
        );
      }
      if (options.privateKey && options.account) {
        throw new Error("Pass either privateKey or account, not both.");
      }
      const privateKey = options.privateKey;
      const account = options.account;
      const payer = account ?? privateKeyToAccount(privateKey as Hex);
      payFn = async (input) => {
        const lzFeeWei =
          options.lzFeeWei === "quote"
            ? await quotePay(input.router, input.invoiceId, input.seller, input.amount6, rpcUrl, payer.address)
            : options.lzFeeWei;
        const result = await payForInvoice({
          ...(account ? { account } : { privateKey }),
          router: input.router,
          usdc: input.usdc,
          invoiceId: input.invoiceId,
          seller: input.seller,
          amount6: input.amount6,
          ...(lzFeeWei !== undefined ? { lzFeeWei } : {}),
          rpcUrl,
        });
        return { txHash: result.txHash };
      };
    }

    paid = await payFn({
      invoiceId,
      seller,
      amount6,
      router: accept.payTo,
      usdc: accept.asset,
    });
  } catch (error) {
    await spendAuthorization.release().catch(() => {});
    throw error;
  }
  baseTx = paid.txHash;
  progress("paid", baseTx);

  const proofHeader = encodeProof(createProof({ invoiceId, txHash: baseTx }));
  const proofHeaders = { [PAYMENT_SIGNATURE_HEADER]: proofHeader };
  let response = await doFetch(proofHeaders);
  const startedAt = Date.now();

  while (response.status === 202) {
    const location = response.headers.get("location");
    if (location) receiptUrl = new URL(location, url).toString();
    progress("pending", response.headers.get("retry-after") ?? undefined);

    const retryAfterText = response.headers.get("retry-after");
    const retryAfterSeconds = retryAfterText !== null ? Number(retryAfterText) : NaN;
    const waitMs =
      Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0
        ? retryAfterSeconds * 1000
        : pollIntervalMs;
    if (Date.now() - startedAt + waitMs > timeoutMs) {
      throw new PassportTimeoutError(
        `Payment ${invoiceId} not settled after ${Math.round(timeoutMs / 1000)} s.`,
        { receiptUrl, invoiceId, baseTx, links: buildLinks(baseTx, stellarTx, receiptUrl) },
      );
    }
    await sleep(waitMs > 0 ? waitMs : 1);
    const remainingMs = timeoutMs - (Date.now() - startedAt);
    if (remainingMs <= 0) {
      throw new PassportTimeoutError(
        `Payment ${invoiceId} not settled after ${Math.round(timeoutMs / 1000)} s.`,
        { receiptUrl, invoiceId, baseTx, links: buildLinks(baseTx, stellarTx, receiptUrl) },
      );
    }
    response = await doFetch(proofHeaders, remainingMs);
  }

  const { body, text } = await readBody(response);
  const bodyRecord = asRecord(body);
  const responseInvoiceId = stringField(bodyRecord.invoiceId);
  if (responseInvoiceId) invoiceId = responseInvoiceId;

  if (response.status === 200 && receiptUrl) {
    try {
      const receiptResponse = await fetchImpl(receiptUrl, {
        signal: AbortSignal.timeout(Math.min(timeoutMs, 10_000)),
      });
      if (receiptResponse.ok) {
        const receipt = asRecord((await readBody(receiptResponse)).body);
        baseTx = stringField(receipt.baseTx) ?? baseTx;
        stellarTx = stringField(receipt.stellarTx);
        lzGuid = stringField(receipt.lzGuid);
      }
    } catch {
      // Receipt lookup is best-effort; the paid 200 body is still returned.
    }
  }

  if (response.status === 200) progress("served", responseInvoiceId ?? invoiceId);

  return {
    status: response.status,
    ok: response.ok,
    body: body as T | string | null,
    text,
    invoiceId: responseInvoiceId ?? invoiceId,
    ...(baseTx ? { baseTx } : {}),
    ...(stellarTx ? { stellarTx } : {}),
    ...(lzGuid ? { lzGuid } : {}),
    links: buildLinks(baseTx, stellarTx, receiptUrl),
    ...(receiptUrl ? { receiptUrl } : {}),
    scheme: "passport",
  };
}
