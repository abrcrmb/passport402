/**
 * Server-only: retry a proven-but-undelivered LayerZero payment from Stellar,
 * then serve the invoice once the payment is settled on Stellar.
 *
 * This mirrors scripts/retry-lz.ts: read LayerZero Scan, check the origin and
 * the EndpointV2 inbound_payload_hash, call lz_receive from the dedicated retry
 * executor (STELLAR_RETRY_KMS_KEY_ID, or STELLAR_RETRY_SECRET as local fallback),
 * wait for is_paid, then call the seller API with the same payment proof. The
 * key is server-side and is never logged. The executor needs only XLM for the
 * fee; it has no settlement owner powers.
 */
import {
  BASE_FEE,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";
import { PAYMENT_SIGNATURE_HEADER, createProof, encodeProof } from "@passport402/sdk/challenge";
import { decodeMessage, type DecodedMessage } from "@passport402/sdk/codec";
import { createStellarReaderFromDeployment, type StellarReader } from "@passport402/sdk/stellar";
import { emitSellerWebhookFromEnv } from "@passport402/sdk/seller-webhook";
import { deployment } from "./deployment";
import { getInvoiceDb } from "./db";
import { links } from "./links";
import { resolveRetryExecutorSigner, type RetryExecutorSigner } from "./retry-executor";
import { getRetryBudgetSnapshot, reserveRetryBudget } from "./retry-guard";
import { recordRetryNote, type RetrySource } from "./retry-notes";

const SCAN_API = (process.env.LZ_SCAN_API_URL || "https://scan-testnet.layerzero-api.com/v1/messages/tx").replace(
  /\/+$/,
  "",
);
const SCAN_TIMEOUT_MS = 8_000;
const SERVE_TIMEOUT_MS = 15_000;
const SEND_TIMEOUT_MS = 20_000;
const PAID_WAIT_MS = 10_000;
const VERIFY_POLL_MS = 3_000;

interface ScanMessage {
  guid?: string;
  status?: { name?: string; message?: string };
  pathway?: {
    srcEid?: number;
    dstEid?: number;
    sender?: { address?: string };
    receiver?: { address?: string };
    nonce?: number;
  };
  source?: { tx?: { txHash?: string; payload?: string } };
  destination?: { status?: string; tx?: { txHash?: string } };
  verification?: { dvn?: { dvns?: Record<string, { proof?: { payloadHash?: string } }> } };
}

export type RetryReason =
  | "not_configured"
  | "not_found"
  | "not_paid"
  | "not_verified"
  | "not_settled"
  | "invalid"
  | "delivery_failed"
  | "budget_limited"
  | "serve_failed"
  | "delivered"
  | "already_paid";

export interface RetryLinks {
  base?: string;
  lzScan?: string;
  stellar?: string;
  receipt?: string;
  receiptPage?: string;
}

export interface RetryDeliveryResult {
  ok: boolean;
  delivered: boolean;
  served: boolean;
  alreadyDelivered: boolean;
  reason: RetryReason;
  message: string;
  invoiceId?: string;
  baseTx?: string;
  stellarTx?: string | null;
  lzGuid?: string | null;
  body?: unknown;
  links?: RetryLinks;
}

export interface RetryDeliveryByTxInput {
  baseTx: string;
  /** When set, the decoded payment message must match this invoice. */
  expectedInvoiceId?: string;
  expectedSeller?: string;
  expectedPrice6?: bigint;
  /** How long to wait for LayerZero verification before giving up. Default 8 s. */
  waitForVerificationMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

function hex32(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hex = value.trim().replace(/^0x/i, "").toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

/** Like hex32, but left-pads a 20-byte EVM address (LayerZero Scan sender) to 32 bytes. */
function paddedHex32(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hex = value.trim().replace(/^0x/i, "").toLowerCase();
  if (/^[0-9a-f]{40}$/.test(hex)) return `${"0".repeat(24)}${hex}`;
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

function shortError(error: unknown, secret?: string): string {
  let text = error instanceof Error ? error.message : String(error);
  if (secret) text = text.split(secret).join("[redacted]");
  return text.replace(/\s+/g, " ").trim().slice(0, 240);
}

function hexFromNative(value: unknown): string | null {
  if (Buffer.isBuffer(value)) return value.length === 32 ? value.toString("hex") : null;
  if (value instanceof Uint8Array) return value.length === 32 ? Buffer.from(value).toString("hex") : null;
  return hex32(value);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function baseLinks(baseTx: string | null | undefined, stellarTx?: string | null): RetryLinks {
  return {
    ...(baseTx ? { base: links.arbTx(baseTx), lzScan: links.lzScan(baseTx) } : {}),
    ...(stellarTx ? { stellar: links.stellarTx(stellarTx) } : {}),
  };
}

async function fetchScan(baseTx: string): Promise<ScanMessage[]> {
  const response = await fetch(`${SCAN_API}/${baseTx}`, {
    headers: { accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(SCAN_TIMEOUT_MS),
  });
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`LayerZero Scan request failed (HTTP ${response.status}).`);
  const payload = (await response.json().catch(() => ({}))) as { data?: ScanMessage[] };
  return Array.isArray(payload.data) ? payload.data : [];
}

/** Pick the message from the PassportRouter to the PassportSettlement peer. */
function pickPaymentMessage(messages: ScanMessage[]): ScanMessage | null {
  const arb = deployment.arbitrumSepolia;
  const stellar = deployment.stellar;
  const routerHex = paddedHex32(arb.router);
  const settlementHex = hex32(stellar.settlementPeerBytes32);
  for (const message of messages) {
    if (Number(message.pathway?.srcEid) !== arb.eid) continue;
    if (Number(message.pathway?.dstEid) !== stellar.eid) continue;
    if (paddedHex32(message.pathway?.sender?.address) !== routerHex) continue;
    if (hex32(message.pathway?.receiver?.address) !== settlementHex && paddedHex32(message.pathway?.receiver?.address) !== settlementHex) {
      continue;
    }
    return message;
  }
  return null;
}

/** Scan DVN proof hash: every DVN proof in the Scan response must agree. */
function scanProofHash(message: ScanMessage): string | null {
  const dvns = message.verification?.dvn?.dvns ?? {};
  const hashes = Object.values(dvns)
    .map((dvn) => hex32(dvn.proof?.payloadHash))
    .filter((hash): hash is string => hash !== null);
  if (hashes.length === 0) return null;
  const first = hashes[0] as string;
  for (const hash of hashes) {
    if (hash !== first) throw new Error("LayerZero Scan returned different DVN proof hashes for this message.");
  }
  return first;
}

function rpcServer(): rpc.Server {
  const rpcUrl = process.env.STELLAR_RPC_URL || deployment.stellar.rpcUrl;
  return new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
}

/** Read inbound_payload_hash on Stellar EndpointV2. Returns 32-byte hex or null. */
async function readInboundPayloadHash(server: rpc.Server, senderHex: string, nonce: number): Promise<string | null> {
  const stellar = deployment.stellar;
  const account = await server.getAccount(stellar.seller);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: stellar.networkPassphrase,
  })
    .addOperation(
      new Contract(stellar.endpointV2).call(
        "inbound_payload_hash",
        nativeToScVal(stellar.settlement, { type: "address" }),
        nativeToScVal(deployment.arbitrumSepolia.eid, { type: "u32" }),
        nativeToScVal(Buffer.from(senderHex, "hex"), { type: "bytes" }),
        nativeToScVal(BigInt(nonce), { type: "u64" }),
      ),
    )
    .setTimeout(30)
    .build();
  const simulation = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(`EndpointV2 inbound_payload_hash simulation failed: ${simulation.error}`);
  }
  const retval = simulation.result?.retval;
  if (!retval) return null;
  return hexFromNative(scValToNative(retval));
}

async function waitForPaid(reader: StellarReader, invoiceId: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await reader.isPaid(invoiceId)) return true;
    } catch {
      // RPC can lag behind the transaction; try again.
    }
    if (Date.now() >= deadline) return false;
    await sleep(1_500);
  }
}

/** Select a fee bid high enough to be included during a Stellar fee surge. */
async function inclusionFeeBid(server: rpc.Server): Promise<string> {
  try {
    const stats = await server.getFeeStats();
    const max = Number(stats.sorobanInclusionFee?.max);
    if (Number.isFinite(max) && max > 0) {
      return String(Math.max(Number(BASE_FEE), Math.floor(max)));
    }
  } catch {
    // Use the base fee when fee stats are unavailable.
  }
  return BASE_FEE;
}

async function sendLzReceive(p: {
  server: rpc.Server;
  signer: RetryExecutorSigner;
  senderHex: string;
  nonce: number;
  guidHex: string;
  payloadHex: string;
  maxFeeStroops: bigint;
}): Promise<{ ok: true; txHash: string } | { ok: false; error: string; budgetLimited?: boolean }> {
  const stellar = deployment.stellar;
  const account = await p.server.getAccount(p.signer.publicKey);
  const minFee = BigInt(BASE_FEE);
  const cap = p.maxFeeStroops > minFee ? p.maxFeeStroops : minFee;
  const rawBid = BigInt(await inclusionFeeBid(p.server));
  const fee = String(rawBid < minFee ? minFee : rawBid > cap ? cap : rawBid);
  const origin = nativeToScVal(
    {
      src_eid: deployment.arbitrumSepolia.eid,
      sender: Buffer.from(p.senderHex, "hex"),
      nonce: BigInt(p.nonce),
    },
    { type: { src_eid: ["symbol", "u32"], sender: ["symbol", "bytes"], nonce: ["symbol", "u64"] } },
  );
  const call = new Contract(stellar.settlement).call(
    "lz_receive",
    nativeToScVal(p.signer.publicKey, { type: "address" }),
    origin,
    nativeToScVal(Buffer.from(p.guidHex, "hex"), { type: "bytes" }),
    nativeToScVal(Buffer.from(p.payloadHex, "hex"), { type: "bytes" }),
    nativeToScVal(Buffer.from([0]), { type: "bytes" }),
    nativeToScVal(0n, { type: "i128" }),
  );
  const tx = new TransactionBuilder(account, { fee, networkPassphrase: stellar.networkPassphrase })
    .addOperation(call)
    .setTimeout(120)
    .build();

  let prepared: ReturnType<TransactionBuilder["build"]>;
  try {
    prepared = await p.server.prepareTransaction(tx);
  } catch (error) {
    return { ok: false, error: `lz_receive simulation failed: ${shortError(error)}` };
  }
  try {
    await p.signer.signTransaction(prepared);
  } catch (error) {
    return { ok: false, error: `lz_receive signing failed: ${shortError(error)}` };
  }

  const reserved = await reserveRetryBudget({ feeStroops: BigInt(fee) });
  if (!reserved.ok) {
    return { ok: false, error: reserved.message, budgetLimited: true };
  }

  let hash: string;
  try {
    const sent = await p.server.sendTransaction(prepared);
    if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
      return { ok: false, error: `Stellar RPC did not accept lz_receive (${sent.status}).` };
    }
    hash = sent.hash;
  } catch (error) {
    return { ok: false, error: `lz_receive send failed: ${shortError(error)}` };
  }

  const deadline = Date.now() + SEND_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const result = await p.server.getTransaction(hash);
      if (result.status === "SUCCESS") return { ok: true, txHash: hash };
      if (result.status === "FAILED") return { ok: false, error: "The lz_receive transaction failed on Stellar." };
    } catch {
      // RPC can lag; keep polling.
    }
    await sleep(1_500);
  }
  return { ok: false, error: "The lz_receive transaction is still pending on Stellar. Retry delivery again." };
}

function failure(
  reason: RetryReason,
  message: string,
  extra: Partial<RetryDeliveryResult> = {},
): RetryDeliveryResult {
  return { ok: false, delivered: false, served: false, alreadyDelivered: false, reason, message, ...extra };
}

/** Verify and deliver one LayerZero message. Does not serve the seller API. */
export async function retryDeliveryByTx(input: RetryDeliveryByTxInput): Promise<RetryDeliveryResult> {
  const stellar = deployment.stellar;
  const baseTx = input.baseTx.toLowerCase();
  const secret = process.env.STELLAR_RETRY_SECRET;
  const resolved = await resolveRetryExecutorSigner();
  if (!resolved.ok) {
    const message =
      resolved.reason === "not_configured"
        ? `${resolved.message} Or use npm run retry-lz -- --invoice <invoiceId> with the owner key.`
        : resolved.message;
    return failure("not_configured", message, { baseTx });
  }
  const signer = resolved.signer;

  const server = rpcServer();
  const reader = createStellarReaderFromDeployment(deployment, stellar.seller);
  const deadline = Date.now() + Math.max(0, input.waitForVerificationMs ?? 8_000);
  let lastMessage = "Waiting for LayerZero verification.";
  let lastSeenGuid: string | null = null;

  for (;;) {
    let message: ScanMessage | null = null;
    try {
      message = pickPaymentMessage(await fetchScan(baseTx));
    } catch (error) {
      lastMessage = shortError(error, secret);
    }
    if (!message) {
      if (!lastMessage.startsWith("LayerZero Scan request")) {
        lastMessage = "LayerZero Scan has no payment message for this transaction yet.";
      }
      if (Date.now() >= deadline) return failure("not_verified", lastMessage, { baseTx });
      await sleep(VERIFY_POLL_MS);
      continue;
    }

    const guidHex = hex32(message.guid);
    const nonce = Number(message.pathway?.nonce);
    const senderHex = paddedHex32(message.pathway?.sender?.address);
    const payload = message.source?.tx?.payload;
    if (!guidHex || !Number.isInteger(nonce) || nonce < 0 || !senderHex) {
      return failure("invalid", "LayerZero Scan message is missing its GUID, nonce or sender.", {
        baseTx,
        lzGuid: `0x${guidHex}`,
      });
    }
    if (guidHex !== lastSeenGuid) {
      lastSeenGuid = guidHex;
      const db = getInvoiceDb();
      const row = input.expectedInvoiceId ? await db.getInvoice(input.expectedInvoiceId.toLowerCase()) : undefined;
      if (row && !row.lzGuid) await db.updateInvoice(row.id, { lzGuid: `0x${guidHex}` });
    }
    if (typeof payload !== "string" || !/^0x[0-9a-fA-F]+$/.test(payload)) {
      return failure("invalid", "LayerZero Scan message has no payload hex.", { baseTx, lzGuid: `0x${guidHex}` });
    }

    let decoded: DecodedMessage;
    try {
      decoded = decodeMessage(payload);
    } catch {
      return failure("invalid", "LayerZero message payload is not a Passport 402 payment.", {
        baseTx,
        lzGuid: `0x${guidHex}`,
      });
    }
    if (input.expectedInvoiceId && decoded.invoiceId.toLowerCase() !== input.expectedInvoiceId.toLowerCase()) {
      return failure("invalid", "The LayerZero message does not match this invoice.", { baseTx, lzGuid: `0x${guidHex}` });
    }
    if (input.expectedSeller && decoded.seller !== input.expectedSeller) {
      return failure("invalid", "The LayerZero message seller does not match this invoice.", {
        baseTx,
        lzGuid: `0x${guidHex}`,
      });
    }
    if (input.expectedPrice6 !== undefined && decoded.amount6 !== input.expectedPrice6) {
      return failure("invalid", "The LayerZero message amount does not match this invoice.", {
        baseTx,
        lzGuid: `0x${guidHex}`,
      });
    }

    const invoiceId = decoded.invoiceId;
    const resultLinks = baseLinks(baseTx);
    const deliveredStatus =
      message.status?.name === "DELIVERED" || message.destination?.status === "SUCCEEDED";

    // Already paid on Stellar (delivery just finished, or the seller row lagged).
    try {
      if (await reader.isPaid(invoiceId)) {
        return {
          ok: true,
          delivered: true,
          served: false,
          alreadyDelivered: true,
          reason: "already_paid",
          message: "This payment is already settled on Stellar.",
          invoiceId,
          baseTx,
          stellarTx: await reader.settlementTx(invoiceId).catch(() => null),
          lzGuid: `0x${guidHex}`,
          links: resultLinks,
        };
      }
    } catch {
      // Fall through to the Scan status check.
    }

    if (deliveredStatus) {
      lastMessage = "LayerZero Scan says delivered, but Stellar has not recorded the payment yet.";
      if (Date.now() >= deadline) {
        return failure("not_settled", lastMessage, { invoiceId, baseTx, lzGuid: `0x${guidHex}`, links: resultLinks });
      }
      await sleep(VERIFY_POLL_MS);
      continue;
    }

    // Compare the Scan DVN proof hash with EndpointV2 on-chain state.
    let proofHash: string | null = null;
    try {
      proofHash = scanProofHash(message);
    } catch (error) {
      return failure("invalid", shortError(error, secret), { invoiceId, baseTx, lzGuid: `0x${guidHex}` });
    }
    if (!proofHash) {
      lastMessage = "LayerZero DVNs have not verified this message yet.";
      if (Date.now() >= deadline) {
        return failure("not_verified", lastMessage, { invoiceId, baseTx, lzGuid: `0x${guidHex}`, links: resultLinks });
      }
      await sleep(VERIFY_POLL_MS);
      continue;
    }

    let onchainHash: string | null = null;
    try {
      onchainHash = await readInboundPayloadHash(server, senderHex, nonce);
    } catch (error) {
      lastMessage = shortError(error, secret);
    }
    if (onchainHash && onchainHash !== proofHash) {
      return failure(
        "invalid",
        `Payload hash mismatch: EndpointV2 has 0x${onchainHash}, LayerZero Scan proof has 0x${proofHash}. Not sending.`,
        { invoiceId, baseTx, lzGuid: `0x${guidHex}`, links: resultLinks },
      );
    }
    if (!onchainHash) {
      if (!lastMessage.startsWith("EndpointV2")) {
        lastMessage = "Stellar EndpointV2 has no verified payload hash for this message yet.";
      }
      if (Date.now() >= deadline) {
        return failure("not_verified", lastMessage, { invoiceId, baseTx, lzGuid: `0x${guidHex}`, links: resultLinks });
      }
      await sleep(VERIFY_POLL_MS);
      continue;
    }

    const budget = await getRetryBudgetSnapshot({ executorAddress: signer.publicKey });
    if (!budget.ok) {
      return failure("budget_limited", budget.message ?? "Retry guard blocked this send.", {
        invoiceId,
        baseTx,
        lzGuid: `0x${guidHex}`,
        links: resultLinks,
      });
    }

    const sent = await sendLzReceive({
      server,
      signer,
      senderHex,
      nonce,
      guidHex,
      payloadHex: payload.replace(/^0x/i, ""),
      maxFeeStroops: budget.maxNextFeeStroops,
    });
    if (!sent.ok) {
      return failure(sent.budgetLimited ? "budget_limited" : "delivery_failed", shortError(sent.error, secret), {
        invoiceId,
        baseTx,
        lzGuid: `0x${guidHex}`,
        links: resultLinks,
      });
    }
    const paid = await waitForPaid(reader, invoiceId, PAID_WAIT_MS);
    return {
      ok: true,
      delivered: true,
      served: false,
      alreadyDelivered: false,
      reason: "delivered",
      message: paid
        ? "LayerZero delivery succeeded and Stellar recorded the payment."
        : "The delivery transaction succeeded; Stellar payment state is still updating.",
      invoiceId,
      baseTx,
      stellarTx: sent.txHash,
      lzGuid: `0x${guidHex}`,
      links: { ...resultLinks, ...(sent.txHash ? { stellar: links.stellarTx(sent.txHash) } : {}) },
    };
  }
}

/** Ask the seller API to serve the paid invoice with the same payment proof. */
function premiumResourcePath(resource: string | undefined): string {
  if (!resource || !resource.startsWith("/api/premium/")) return "/api/premium/asset-report";
  return resource;
}

async function serveInvoice(
  invoiceId: string,
  baseTx: string,
  baseUrl: string,
  resource?: string,
): Promise<{ ok: true; body: unknown } | { ok: false; message: string }> {
  let response: Response;
  try {
    const proof = encodeProof(createProof({ invoiceId, txHash: baseTx }));
    response = await fetch(`${baseUrl.replace(/\/+$/, "")}${premiumResourcePath(resource)}`, {
      method: "GET",
      headers: { [PAYMENT_SIGNATURE_HEADER]: proof },
      cache: "no-store",
      signal: AbortSignal.timeout(SERVE_TIMEOUT_MS),
    });
  } catch (error) {
    return { ok: false, message: `Payment is settled on Stellar, but the API call failed: ${shortError(error)}` };
  }
  const text = await response.text().catch(() => "");
  if (response.status === 200) return { ok: true, body: parseJson(text) };
  if (response.status === 202) {
    return { ok: false, message: "Payment is settling on Stellar. Wait a few seconds and retry delivery." };
  }
  return {
    ok: false,
    message: `Payment is settled on Stellar, but the API returned HTTP ${response.status}. Open the receipt and retry.`,
  };
}

/**
 * Retry delivery for a seller invoice that is still proof_received (or paid
 * but not served), then serve it once settled. No second payment is made.
 */
export interface RetryInvoiceInput {
  invoiceId: string;
  baseUrl: string;
  waitForVerificationMs?: number;
  source?: RetrySource;
}

/** Exported wrapper: retry the invoice, then save the last retry note for the operator view. */
export async function retryInvoiceDelivery(input: RetryInvoiceInput): Promise<RetryDeliveryResult> {
  const result = await retryInvoiceDeliveryCore(input);
  if (result.reason !== "not_found") {
    const source = input.source ?? "server";
    await recordRetryNote(result.invoiceId ?? input.invoiceId, {
      at: Math.floor(Date.now() / 1000),
      source,
      reason: result.reason,
      message: result.message,
      delivered: result.delivered,
      served: result.served,
    });
    const invoiceId = (result.invoiceId ?? input.invoiceId).toLowerCase();
    const invoice = await getInvoiceDb().getInvoice(invoiceId).catch(() => undefined);
    if (invoice) {
      emitSellerWebhookFromEnv({
        event: "invoice.retried",
        invoice: {
          ...invoice,
          ...(result.baseTx ? { baseTx: result.baseTx } : {}),
          ...(result.stellarTx !== undefined ? { stellarTx: result.stellarTx } : {}),
          ...(result.lzGuid !== undefined ? { lzGuid: result.lzGuid } : {}),
          ...(result.served ? { status: "served" } : {}),
        },
        retry: {
          source,
          reason: result.reason,
          message: result.message,
          delivered: result.delivered,
          served: result.served,
        },
      });
    }
  }
  return result;
}

async function retryInvoiceDeliveryCore(input: RetryInvoiceInput): Promise<RetryDeliveryResult> {
  const db = getInvoiceDb();
  const invoiceId = input.invoiceId.toLowerCase();
  const invoice = await db.getInvoice(invoiceId);
  if (!invoice) return failure("not_found", "Invoice not found.");
  const baseTx = invoice.baseTx?.toLowerCase() ?? null;
  const base = {
    receipt: links.receiptApi(invoice.id),
    receiptPage: links.receiptPage(invoice.id),
    ...baseLinks(baseTx, invoice.stellarTx),
  };

  if (invoice.status === "served" && invoice.servedPayload) {
    return {
      ok: true,
      delivered: true,
      served: true,
      alreadyDelivered: true,
      reason: "already_paid",
      message: "This payment is already settled and the API served the report.",
      invoiceId: invoice.id,
      baseTx: baseTx ?? undefined,
      stellarTx: invoice.stellarTx,
      lzGuid: invoice.lzGuid,
      body: parseJson(invoice.servedPayload),
      links: base,
    };
  }
  if (invoice.status === "challenged" || invoice.status === "failed") {
    return failure("not_paid", "This invoice has no proven payment to settle.", {
      invoiceId: invoice.id,
      baseTx: baseTx ?? undefined,
      links: base,
    });
  }
  if (!baseTx) {
    return failure("not_paid", "No payment transaction is recorded for this invoice yet.", {
      invoiceId: invoice.id,
      links: base,
    });
  }

  const core = await retryDeliveryByTx({
    baseTx,
    expectedInvoiceId: invoice.id,
    expectedSeller: invoice.seller,
    expectedPrice6: BigInt(invoice.price6),
    waitForVerificationMs: input.waitForVerificationMs ?? 8_000,
  });
  const lzGuid = core.lzGuid ?? invoice.lzGuid;
  if (core.lzGuid && !invoice.lzGuid) await db.updateInvoice(invoice.id, { lzGuid: core.lzGuid });
  if (!core.ok) {
    return {
      ...core,
      links: { ...base, ...core.links, receipt: base.receipt, receiptPage: base.receiptPage },
    };
  }

  const served = await serveInvoice(invoice.id, baseTx, input.baseUrl, invoice.resource);
  if (!served.ok) {
    return {
      ok: false,
      delivered: true,
      served: false,
      alreadyDelivered: core.alreadyDelivered,
      reason: "serve_failed",
      message: served.message,
      invoiceId: invoice.id,
      baseTx,
      stellarTx: core.stellarTx ?? invoice.stellarTx,
      lzGuid,
      links: { ...base, ...core.links, ...(core.stellarTx ? { stellar: links.stellarTx(core.stellarTx) } : {}) },
    };
  }

  const updated = await db.getInvoice(invoice.id);
  const stellarTx = updated?.stellarTx ?? core.stellarTx ?? null;
  return {
    ok: true,
    delivered: true,
    served: true,
    alreadyDelivered: core.alreadyDelivered,
    reason: "delivered",
    message: "Payment settled on Stellar and the API served the report.",
    invoiceId: invoice.id,
    baseTx,
    stellarTx,
    lzGuid: updated?.lzGuid ?? lzGuid,
    body: served.body,
    links: {
      ...base,
      ...core.links,
      ...(stellarTx ? { stellar: links.stellarTx(stellarTx) } : {}),
      receipt: base.receipt,
      receiptPage: base.receiptPage,
    },
  };
}
