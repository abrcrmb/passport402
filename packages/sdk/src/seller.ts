/**
 * Seller middleware: withPassport(handler, opts). Server only.
 *
 * The proof header is only a hint. The middleware reads Stellar is_paid and
 * get_payment before it calls the handler, and caches a served payload for 15 min.
 */
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { isValidSellerStrKey } from "./codec.ts";
import {
  PAYMENT_REQUIRED_HEADER,
  PAYMENT_RESPONSE_HEADER,
  PAYMENT_SIGNATURE_HEADER,
  STELLAR_TESTNET_NETWORK,
  createPaymentRequired,
  decodeAnyProof,
  encodeHeaderJson,
  encodePaymentRequired,
  parseUsdc6,
  type ExactStellarProof,
} from "./challenge.ts";
import { openInvoiceDb } from "./db.ts";
import { loadDeployment } from "./deployment.ts";
import { createStellarReaderFromDeployment } from "./stellar.ts";
import {
  createExactStellarRequirement,
  createX402FacilitatorPool,
  exactStellarAcceptMismatch,
  X402FacilitatorError,
  type X402FacilitatorPool,
} from "./x402.ts";
import type {
  Deployment,
  Hex,
  Invoice,
  InvoicePatch,
  InvoiceStore,
  PassportChainReader,
  PassportHandlerContext,
  PassportHandlerResult,
} from "./types.ts";
import {
  buildSellerWebhookEvent,
  deliverSellerWebhook,
  sellerWebhookConfig,
  type SellerWebhookConfig,
  type SellerWebhookEventName,
} from "./seller-webhook.ts";

export type PassportHandler = (
  request: Request,
  context: PassportHandlerContext,
) => Promise<Response | PassportHandlerResult> | Response | PassportHandlerResult;

export interface WithPassportOptions {
  /** Price in USDC as a decimal string, for example "0.25". */
  price: string;
  /** Seller Stellar address (G...) or contract ID (C...). */
  stellarAddress: string;
  /** Stable resource key. Default: request URL pathname. */
  resource?: string;
  description?: string;
  mimeType?: string;
  maxTimeoutSeconds?: number;
  publicUrl?: string;
  deployment?: Deployment;
  store?: InvoiceStore;
  chain?: PassportChainReader;
  /** Unix seconds clock. Default: Date.now()/1000. */
  now?: () => number;
  /** Delete unpaid invoice rows older than this. Default: 900 (15 min). */
  unpaidInvoiceTtlSeconds?: number;
  /** Max new invoices per window before the seller answers 429. Default: 60. Set 0 to disable. */
  maxNewInvoicesPerWindow?: number;
  /** Window for the new-invoice limit, in seconds. Default: 60. */
  invoiceWindowSeconds?: number;
  /** Offer the standard x402 Stellar `exact` option next to `passport`. Default: true. */
  x402Stellar?: boolean;
  /** x402 facilitator base URL. Default: X402_FACILITATOR_URL or https://x402.org/facilitator. */
  x402FacilitatorUrl?: string;
  /** Secondary x402 facilitator base URL for failover. Default: X402_FACILITATOR_FALLBACK_URL, or disabled when unset. */
  x402FallbackFacilitatorUrl?: string;
  /** Optional auth header for the fallback facilitator only. Default: X402_FACILITATOR_FALLBACK_AUTH_HEADER, or disabled when unset. */
  x402FallbackFacilitatorAuthHeader?: string;
  /** Optional shared facilitator pool. When set, the seller uses it instead of creating a new pool. */
  x402FacilitatorPool?: X402FacilitatorPool;
  /** Injected fetch for x402 facilitator calls (tests). Default: globalThis.fetch. */
  fetchImpl?: typeof fetch;
  /** Optional signed seller webhook. Default: SELLER_WEBHOOK_URL and SELLER_WEBHOOK_SECRET from env. */
  webhook?: SellerWebhookConfig & { fetchImpl?: typeof fetch };
}

const SERVED_CACHE_SECONDS = 15 * 60;
const PAID_READ_CACHE_MS = 1_000;
const RETRY_AFTER_SECONDS = 2;
const UNPAID_INVOICE_TTL_SECONDS = 15 * 60;
const MAX_NEW_INVOICES_PER_WINDOW = 60;
const INVOICE_WINDOW_SECONDS = 60;
const RATE_LIMIT_RETRY_AFTER_SECONDS = 10;

let defaultStore: InvoiceStore | null = null;

function getDefaultStore(): InvoiceStore {
  if (!defaultStore) {
    const dataDir = process.env.DATA_DIR || "./data";
    defaultStore = openInvoiceDb(resolve(dataDir, "passport.db"));
  }
  return defaultStore;
}

function jsonResponse(
  body: unknown,
  status: number,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

function isResponse(value: unknown): value is Response {
  return typeof Response !== "undefined" && value instanceof Response;
}

export function withPassport(handler: PassportHandler, options: WithPassportOptions): (request: Request) => Promise<Response> {
  const price6 = parseUsdc6(options.price);
  if (price6 <= 0n) throw new Error("price must be greater than zero.");
  const price7 = price6 * 10n;
  if (!isValidSellerStrKey(options.stellarAddress)) {
    throw new Error("stellarAddress must be a valid Stellar G... or C... StrKey.");
  }

  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const store = options.store ?? getDefaultStore();
  const webhook = options.webhook ?? sellerWebhookConfig();
  const webhookFetch = options.webhook?.fetchImpl;
  function emitSellerEvent(
    event: SellerWebhookEventName,
    invoice: Partial<Invoice> & Pick<Invoice, "id" | "resource" | "seller" | "price6" | "price7" | "status">,
    retry?: Record<string, unknown>,
  ): void {
    if (!webhook) return;
    const payload = buildSellerWebhookEvent(event, invoice, { retry });
    void deliverSellerWebhook({
      url: webhook.url,
      secret: webhook.secret,
      event: payload,
      fetchImpl: webhookFetch,
    }).catch(() => undefined);
  }
  let deploymentCache: Deployment | null = options.deployment ?? null;
  const getDeployment = (): Deployment => {
    if (!deploymentCache) deploymentCache = loadDeployment();
    return deploymentCache;
  };
  let chainCache: PassportChainReader | null = options.chain ?? null;
  const getChain = (): PassportChainReader => {
    if (!chainCache) chainCache = createStellarReaderFromDeployment(getDeployment());
    return chainCache;
  };
  const paidCache = new Map<string, { value: boolean; atMs: number }>();
  const unpaidTtlSeconds = options.unpaidInvoiceTtlSeconds ?? UNPAID_INVOICE_TTL_SECONDS;
  const maxNewInvoices = options.maxNewInvoicesPerWindow ?? MAX_NEW_INVOICES_PER_WINDOW;
  const invoiceWindowSeconds = options.invoiceWindowSeconds ?? INVOICE_WINDOW_SECONDS;

  const seller = options.stellarAddress;
  const x402Facilitator =
    options.x402FacilitatorPool ??
    createX402FacilitatorPool({
      ...(options.x402FacilitatorUrl ? { url: options.x402FacilitatorUrl } : {}),
      ...(options.x402FallbackFacilitatorUrl !== undefined
        ? { fallbackUrl: options.x402FallbackFacilitatorUrl }
        : {}),
      ...(options.x402FallbackFacilitatorAuthHeader !== undefined
        ? { fallbackAuthHeader: options.x402FallbackFacilitatorAuthHeader }
        : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });

  function makeChallenge(
    request: Request,
    resource: string,
    invoiceId: Hex,
    error?: string,
  ): Response {
    const deployment = getDeployment();
    const origin = options.publicUrl ?? new URL(request.url).origin;
    const resourceUrl = resource.startsWith("http")
      ? resource
      : `${origin.replace(/\/$/, "")}/${resource.replace(/^\//, "")}`;
    const challenge = createPaymentRequired({
      invoiceId,
      amount6: price6.toString(),
      amount7: price7.toString(),
      asset: deployment.arbitrumSepolia.usdc,
      payTo: deployment.arbitrumSepolia.router,
      stellarSeller: seller,
      stellarSettlement: deployment.stellar.settlement,
      stellarAsset: deployment.stellar.usdcSac,
      resourceUrl,
      description: options.description,
      mimeType: options.mimeType,
      maxTimeoutSeconds: options.maxTimeoutSeconds,
      error,
      x402Stellar: options.x402Stellar !== false,
    });
    const receipt = `/api/passport/receipt/${invoiceId}`;
    return jsonResponse(
      {
        error: challenge.error ?? "Payment required",
        invoiceId,
        payWith: "passport-fetch",
        receipt,
      },
      402,
      { [PAYMENT_REQUIRED_HEADER]: encodePaymentRequired(challenge) },
    );
  }

  async function createChallengeInvoice(request: Request, resource: string, error?: string): Promise<Response> {
    // Unpaid rows expire after the proof retry window (15 min). Paid rows stay.
    await store.pruneUnpaidInvoices?.(now() - unpaidTtlSeconds);
    if (store.countInvoicesSince && maxNewInvoices > 0 && invoiceWindowSeconds > 0) {
      const recent = await store.countInvoicesSince(now() - invoiceWindowSeconds);
      if (recent >= maxNewInvoices) {
        return jsonResponse(
          { error: "Too many new invoices; try again shortly", payWith: "passport-fetch" },
          429,
          { "Retry-After": String(RATE_LIMIT_RETRY_AFTER_SECONDS) },
        );
      }
    }
    let invoiceId: Hex;
    do {
      invoiceId = `0x${randomBytes(32).toString("hex")}` as Hex;
    } while (await store.getInvoice(invoiceId));
    await store.createInvoice({
      id: invoiceId,
      resource,
      seller,
      price6: price6.toString(),
      price7: price7.toString(),
      status: "challenged",
      createdAt: now(),
      proofAt: null,
      paidAt: null,
      servedAt: null,
      baseTx: null,
      lzGuid: null,
      stellarTx: null,
      servedPayload: null,
    });
    return makeChallenge(request, resource, invoiceId, error);
  }

  async function handleExactStellar(
    request: Request,
    resource: string,
    proof: ExactStellarProof,
  ): Promise<Response> {
    if (options.x402Stellar === false) {
      return createChallengeInvoice(request, resource, "Standard x402 Stellar payments are not enabled; pay this new invoice");
    }
    const deployment = getDeployment();
    const requirement = createExactStellarRequirement({
      amount7: price7.toString(),
      stellarAsset: deployment.stellar.usdcSac,
      seller,
      maxTimeoutSeconds: options.maxTimeoutSeconds,
    });
    const mismatch = exactStellarAcceptMismatch(proof.accepted, requirement);
    if (mismatch) {
      return createChallengeInvoice(request, resource, `${mismatch} Pay this new invoice`);
    }

    let flow;
    try {
      flow = await x402Facilitator.verifyAndSettle({ proof, requirement });
    } catch (error) {
      const settlementUnavailable = error instanceof X402FacilitatorError && error.stage === "settle";
      return jsonResponse(
        {
          error: settlementUnavailable
            ? "x402 settlement unavailable; payment was not accepted"
            : "x402 facilitator unavailable; payment was not accepted",
          detail: error instanceof Error ? error.message : String(error),
        },
        503,
        { "Retry-After": String(RETRY_AFTER_SECONDS) },
      );
    }
    const verified = flow.verified;
    if (!verified.isValid) {
      return createChallengeInvoice(
        request,
        resource,
        verified.invalidMessage ?? verified.invalidReason ?? "x402 payment verification failed; pay this new invoice",
      );
    }
    const settled = flow.settled;
    if (!settled) {
      return jsonResponse(
        {
          error: "x402 settlement response was missing; check the Stellar transaction before paying again",
        },
        502,
      );
    }
    if (!settled.success) {
      return createChallengeInvoice(
        request,
        resource,
        settled.errorMessage ?? settled.errorReason ?? "x402 settlement failed; pay this new invoice",
      );
    }
    if (settled.network !== STELLAR_TESTNET_NETWORK || !/^[0-9a-fA-F]{64}$/.test(settled.transaction)) {
      return jsonResponse(
        {
          error: "x402 settlement response was incomplete; check the Stellar transaction before paying again",
          transaction: settled.transaction,
        },
        502,
      );
    }

    let invoiceId: Hex;
    do {
      invoiceId = `0x${randomBytes(32).toString("hex")}` as Hex;
    } while (await store.getInvoice(invoiceId));
    const payer = settled.payer ?? verified.payer ?? "";
    const createdAt = now();
    const paidInvoice: Invoice = {
      id: invoiceId,
      resource,
      seller,
      price6: price6.toString(),
      price7: price7.toString(),
      status: "paid",
      createdAt,
      proofAt: createdAt,
      paidAt: createdAt,
      servedAt: null,
      baseTx: null,
      lzGuid: null,
      stellarTx: settled.transaction,
      servedPayload: null,
    };
    await store.createInvoice(paidInvoice);
    emitSellerEvent("invoice.paid", paidInvoice);
    const payment = {
      invoiceId,
      seller,
      amount7: price7,
      payer,
      settledAt: now(),
    };
    const paymentHeaders = {
      [PAYMENT_RESPONSE_HEADER]: encodeHeaderJson({
        success: true,
        transaction: settled.transaction,
        network: STELLAR_TESTNET_NETWORK,
        ...(payer ? { payer } : {}),
      }),
    };

    let result: Response | PassportHandlerResult;
    try {
      result = await handler(request, { invoiceId, payment });
    } catch {
      await store.updateInvoice(invoiceId, { status: "failed" });
      emitSellerEvent("invoice.failed", { ...paidInvoice, status: "failed" });
      return jsonResponse({ error: "Handler failed after payment", invoiceId }, 500, paymentHeaders);
    }

    if (isResponse(result)) {
      const status = result.status;
      const bodyText = await result.text();
      const headers: Record<string, string> = {};
      result.headers.forEach((value, key) => {
        headers[key] = value;
      });
      if (status >= 400) {
        await store.updateInvoice(invoiceId, { status: "failed" });
        emitSellerEvent("invoice.failed", { ...paidInvoice, status: "failed" });
        return new Response(bodyText, { status, headers: { ...headers, ...paymentHeaders } });
      }
      if (!headers["content-type"]) headers["content-type"] = "application/json; charset=utf-8";
      const servedAt = now();
      await store.updateInvoice(invoiceId, { status: "served", servedAt, servedPayload: bodyText });
      emitSellerEvent("invoice.served", { ...paidInvoice, status: "served", servedAt, servedPayload: bodyText });
      return new Response(bodyText, { status, headers: { ...headers, ...paymentHeaders } });
    }

    const status = result.status ?? 200;
    const headers: Record<string, string> = {
      "content-type": "application/json; charset=utf-8",
      ...(result.headers ?? {}),
    };
    const bodyText = result.body === undefined ? "" : JSON.stringify(result.body);
    if (status >= 400) {
      await store.updateInvoice(invoiceId, { status: "failed" });
      emitSellerEvent("invoice.failed", { ...paidInvoice, status: "failed" });
      return new Response(bodyText, { status, headers: { ...headers, ...paymentHeaders } });
    }
    const servedAt = now();
    await store.updateInvoice(invoiceId, { status: "served", servedAt, servedPayload: bodyText });
    emitSellerEvent("invoice.served", { ...paidInvoice, status: "served", servedAt, servedPayload: bodyText });
    return new Response(bodyText, { status, headers: { ...headers, ...paymentHeaders } });
  }

  async function readIsPaid(invoiceId: string): Promise<boolean> {
    const cached = paidCache.get(invoiceId);
    const nowMs = now() * 1000;
    if (cached && nowMs - cached.atMs < PAID_READ_CACHE_MS) return cached.value;
    const value = await getChain().isPaid(invoiceId);
    if (paidCache.size >= 1_000) {
      for (const [key, entry] of paidCache) {
        if (nowMs - entry.atMs >= PAID_READ_CACHE_MS) paidCache.delete(key);
      }
      if (paidCache.size >= 1_000) paidCache.clear();
    }
    paidCache.set(invoiceId, { value, atMs: nowMs });
    return value;
  }

  async function finishServed(
    invoiceId: string,
    status: number,
    bodyText: string,
    headers: Record<string, string>,
    extraPatch: InvoicePatch = {},
  ): Promise<Response> {
    const servedAt = now();
    const existing = await store.getInvoice(invoiceId);
    await store.updateInvoice(invoiceId, {
      status: "served",
      servedAt,
      servedPayload: bodyText,
      ...extraPatch,
    });
    if (existing) {
      emitSellerEvent("invoice.served", {
        ...existing,
        status: "served",
        servedAt,
        servedPayload: bodyText,
        ...extraPatch,
      });
    }
    return new Response(bodyText, { status, headers });
  }

  async function markFailed(invoiceId: string): Promise<void> {
    const existing = await store.getInvoice(invoiceId);
    await store.updateInvoice(invoiceId, { status: "failed" });
    if (existing) emitSellerEvent("invoice.failed", { ...existing, status: "failed" });
  }

  return async function passportMiddleware(request: Request): Promise<Response> {
    const url = new URL(request.url);
    // The paid resource includes the query string. One payment covers only the
    // URL (path and query) that was challenged, not other query values.
    const resource = `${options.resource ?? url.pathname}${url.search}`;

    const signature = request.headers.get(PAYMENT_SIGNATURE_HEADER);
    if (!signature) {
      return createChallengeInvoice(request, resource);
    }

    let proof;
    try {
      proof = decodeAnyProof(signature);
    } catch {
      return createChallengeInvoice(request, resource, "Invalid payment proof; pay this new invoice");
    }
    if (!("scheme" in proof)) {
      return handleExactStellar(request, resource, proof);
    }

    const invoiceId = proof.payload.invoiceId.toLowerCase();
    const invoice = await store.getInvoice(invoiceId);
    if (!invoice) {
      return createChallengeInvoice(request, resource, "Unknown payment proof; pay this new invoice");
    }
    // Legacy rows stored only the path. They still match, but only by path.
    const legacyPathOnly = !invoice.resource.includes("?") && invoice.resource === url.pathname;
    if (invoice.resource !== resource && !legacyPathOnly) {
      return jsonResponse(
        { error: "Payment proof is for a different resource", invoiceId },
        403,
      );
    }

    // The proof must carry the payment tx hash stored for this invoice.
    // The invoice id alone is not enough to read a cached body.
    const proofTx = proof.payload.txHash ? proof.payload.txHash.toLowerCase() : null;
    const expectedTx = invoice.baseTx ? invoice.baseTx.toLowerCase() : null;
    const txMatches = proofTx !== null && expectedTx !== null && proofTx === expectedTx;
    if (expectedTx !== null && !txMatches) {
      return jsonResponse(
        {
          error: "Payment proof must include the transaction hash for this invoice",
          invoiceId: invoice.id,
        },
        403,
      );
    }

    const servedCacheFresh =
      invoice.status === "served" &&
      invoice.servedAt !== null &&
      invoice.servedPayload !== null &&
      now() - invoice.servedAt <= SERVED_CACHE_SECONDS;

    if (servedCacheFresh && txMatches) {
      return new Response(invoice.servedPayload as string, {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    const receipt = `/api/passport/receipt/${invoice.id}`;
    let paid: boolean;
    try {
      paid = await readIsPaid(invoice.id);
    } catch (error) {
      return jsonResponse(
        {
          error: "Stellar read failed; retry later",
          detail: error instanceof Error ? error.message : String(error),
          invoiceId: invoice.id,
          receipt,
        },
        503,
        { "Retry-After": String(RETRY_AFTER_SECONDS) },
      );
    }

    if (!paid) {
      const patch: InvoicePatch = { status: "proof_received", proofAt: now() };
      if (proof.payload.txHash) patch.baseTx = proof.payload.txHash;
      await store.updateInvoice(invoice.id, patch);
      return jsonResponse(
        { status: "pending", invoiceId: invoice.id, receipt },
        202,
        { Location: receipt, "Retry-After": String(RETRY_AFTER_SECONDS) },
      );
    }

    const payment = await getChain().getPayment(invoice.id);
    if (
      !payment ||
      payment.seller !== invoice.seller ||
      payment.amount7 !== BigInt(invoice.price7)
    ) {
      // This invoice was paid with the wrong seller or amount (for example a
      // griefer used it first). Mark it failed and offer a fresh invoice, so
      // the client can pay again instead of getting 403 forever.
      await store.updateInvoice(invoice.id, { status: "failed" });
      emitSellerEvent("invoice.failed", { ...invoice, status: "failed" });
      return createChallengeInvoice(
        request,
        resource,
        "Payment does not match this invoice; pay this new invoice",
      );
    }

    // A legacy served row with no stored tx hash was just checked on-chain.
    // Return its cached body without running the handler again.
    if (servedCacheFresh) {
      return new Response(invoice.servedPayload as string, {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    let settlementTx: string | null = null;
    const chain = getChain();
    if (typeof chain.settlementTx === "function") {
      try {
        settlementTx = await chain.settlementTx(invoice.id);
      } catch {
        settlementTx = null;
      }
    }
    const paidAt = now();
    const paidPatch: InvoicePatch = {
      status: "paid",
      paidAt,
      ...(settlementTx ? { stellarTx: settlementTx } : {}),
      ...(proof.payload.txHash && !invoice.baseTx ? { baseTx: proof.payload.txHash } : {}),
    };
    await store.updateInvoice(invoice.id, paidPatch);
    emitSellerEvent("invoice.paid", { ...invoice, ...paidPatch });

    let result: Response | PassportHandlerResult;
    try {
      result = await handler(request, { invoiceId: invoice.id, payment });
    } catch {
      await markFailed(invoice.id);
      return jsonResponse(
        { error: "Handler failed after payment", invoiceId: invoice.id },
        500,
      );
    }

    if (isResponse(result)) {
      const status = result.status;
      const bodyText = await result.text();
      const headers: Record<string, string> = {};
      result.headers.forEach((value, key) => {
        headers[key] = value;
      });
      if (status >= 400) {
        await markFailed(invoice.id);
        return new Response(bodyText, { status, headers });
      }
      if (!headers["content-type"]) headers["content-type"] = "application/json; charset=utf-8";
      return finishServed(invoice.id, status, bodyText, headers);
    }

    const status = result.status ?? 200;
    const headers: Record<string, string> = {
      "content-type": "application/json; charset=utf-8",
      ...(result.headers ?? {}),
    };
    const bodyText = result.body === undefined ? "" : JSON.stringify(result.body);
    if (status >= 400) {
      await markFailed(invoice.id);
      return new Response(bodyText, { status, headers });
    }
    return finishServed(invoice.id, status, bodyText, headers);
  };
}
