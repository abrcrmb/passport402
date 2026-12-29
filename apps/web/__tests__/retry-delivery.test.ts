import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface FakeInvoiceRow {
  id: string;
  resource: string;
  seller: string;
  price6: string;
  price7: string;
  status: string;
  createdAt: number;
  proofAt: number | null;
  paidAt: number | null;
  servedAt: number | null;
  baseTx: string | null;
  lzGuid: string | null;
  stellarTx: string | null;
  servedPayload: string | null;
}

const state = vi.hoisted(() => ({
  invoices: new Map<string, FakeInvoiceRow>(),
  kv: new Map<string, string>(),
  xlmBalance: "25.0000000",
  inboundHash: null as string | null,
  feeStatsMax: "200000" as string | null,
  feeStatsError: false,
  sentLzReceive: false,
  builtTxs: [] as { fee: string; method: string | undefined }[],
  preparedTxs: [] as unknown[],
  sentTxs: [] as unknown[],
  serverCalls: [] as string[],
  scanMessages: [] as unknown[],
}));

const kmsCreateSigner = vi.hoisted(() => vi.fn());
const kmsSignTransaction = vi.hoisted(() => vi.fn(async (_tx: unknown) => {}));

vi.mock("@passport402/sdk/kms", () => ({
  createKmsStellarSigner: kmsCreateSigner,
}));

vi.mock("@stellar/stellar-sdk", () => {
  class Contract {
    constructor(public readonly id: string) {}
    call(method: string, ...args: unknown[]) {
      return { id: this.id, method, args };
    }
  }
  class TransactionBuilder {
    ops: { method?: string; args?: unknown[] }[] = [];
    constructor(
      public readonly account: unknown,
      public readonly opts: { fee: string; networkPassphrase: string },
    ) {}
    addOperation(op: { method?: string; args?: unknown[] }) {
      this.ops.push(op);
      return this;
    }
    setTimeout() {
      return this;
    }
    build() {
      state.builtTxs.push({ fee: this.opts.fee, method: this.ops[0]?.method });
      return { ops: this.ops, fee: this.opts.fee, sign: vi.fn() };
    }
  }
  class Server {
    constructor(public readonly url: string) {}
    async getAccount() {
      state.serverCalls.push("getAccount");
      return { accountId: "GTESTACCOUNT", sequence: "1" };
    }
    async simulateTransaction(tx: { ops: { method?: string }[] }) {
      state.serverCalls.push(`simulate:${tx.ops[0]?.method ?? "unknown"}`);
      if (tx.ops[0]?.method === "inbound_payload_hash") {
        return {
          result: {
            retval: state.inboundHash ? Buffer.from(state.inboundHash, "hex") : null,
          },
        };
      }
      return { result: { retval: true } };
    }
    async getFeeStats() {
      if (state.feeStatsError) throw new Error("fee stats unavailable");
      return { sorobanInclusionFee: { max: state.feeStatsMax } };
    }
    async prepareTransaction(tx: unknown) {
      state.serverCalls.push("prepareTransaction");
      state.preparedTxs.push(tx);
      return { ...(tx as object), sign: vi.fn() };
    }
    async sendTransaction(tx: unknown) {
      state.serverCalls.push("sendTransaction");
      state.sentTxs.push(tx);
      state.sentLzReceive = true;
      return { status: "PENDING", hash: STELLAR_TX };
    }
    async getTransaction(hash: string) {
      state.serverCalls.push("getTransaction");
      return { status: "SUCCESS", hash };
    }
  }
  return {
    BASE_FEE: "100",
    Contract,
    Keypair: {
      fromSecret: vi.fn((secret: string) => {
        if (secret !== "SVALID") throw new Error("bad secret");
        return { publicKey: () => SELLER };
      }),
    },
    TransactionBuilder,
    nativeToScVal: vi.fn((value: unknown) => value),
    scValToNative: vi.fn((value: unknown) => value),
    rpc: { Server, Api: { isSimulationError: () => false } },
  };
});

vi.mock("@passport402/sdk/stellar", () => ({
  createStellarReaderFromDeployment: vi.fn(() => ({
    async isPaid() {
      return state.sentLzReceive;
    },
    async settlementTx() {
      return null;
    },
    async getPayment() {
      return null;
    },
    async vaultBalance() {
      return 0n;
    },
    async readConfig() {
      throw new Error("unused");
    },
  })),
}));

vi.mock("../lib/db", () => ({
  getInvoiceDb: () => ({
    getInvoice: async (id: string) => state.invoices.get(id),
    updateInvoice: async (id: string, patch: Partial<FakeInvoiceRow>) => {
      const current = state.invoices.get(id);
      if (current) state.invoices.set(id, { ...current, ...patch, id });
    },
    kvGet: async (key: string) => state.kv.get(key),
    kvSet: async (key: string, value: string) => {
      state.kv.set(key, value);
    },
  }),
}));

import { PAYMENT_SIGNATURE_HEADER, decodeProof } from "@passport402/sdk/challenge";
import { encodeMessageHex } from "@passport402/sdk/codec";
import { deployment } from "../lib/deployment";
import { retryDeliveryByTx, retryInvoiceDelivery } from "../lib/retry-delivery";

const INVOICE_ID = `0x${"11".repeat(32)}`;
const BASE_TX = `0x${"22".repeat(32)}`;
const GUID = `0x${"33".repeat(32)}`;
const PAYLOAD_HASH = "44".repeat(32);
const STELLAR_TX = "55".repeat(32);
const SELLER = deployment.stellar.seller;
const BASE_URL = "https://passport402.up.railway.app";
const PAYER = `0x${"66".repeat(20)}`;

const PAYLOAD = encodeMessageHex({
  invoiceId: INVOICE_ID,
  seller: SELLER,
  amount6: 250_000n,
  payer: PAYER,
});

function scanMessage(overrides: Record<string, unknown> = {}) {
  return {
    guid: GUID,
    status: { name: "INFLIGHT" },
    pathway: {
      srcEid: deployment.arbitrumSepolia.eid,
      dstEid: deployment.stellar.eid,
      sender: { address: deployment.arbitrumSepolia.router },
      receiver: { address: deployment.stellar.settlementPeerBytes32 },
      nonce: 7,
    },
    source: { tx: { txHash: BASE_TX, payload: PAYLOAD } },
    destination: { status: "PENDING" },
    verification: {
      dvn: { dvns: { "0xdvn": { proof: { payloadHash: PAYLOAD_HASH } } } },
    },
    ...overrides,
  };
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url.includes("/v1/messages/tx/")) {
    return Response.json({ data: state.scanMessages });
  }
  if (url.includes("/accounts/")) {
    return Response.json({
      account_id: SELLER,
      balances: [{ asset_type: "native", balance: state.xlmBalance }],
    });
  }
  if (url.endsWith("/api/premium/asset-report")) {
    return Response.json({ report: "live horizon data" });
  }
  return new Response("not found", { status: 404 });
});

function seedProofReceivedInvoice(): void {
  state.invoices.set(INVOICE_ID, {
    id: INVOICE_ID,
    resource: "/api/premium/asset-report",
    seller: SELLER,
    price6: "250000",
    price7: "2500000",
    status: "proof_received",
    createdAt: 1_800_000_000,
    proofAt: 1_800_000_010,
    paidAt: null,
    servedAt: null,
    baseTx: BASE_TX,
    lzGuid: null,
    stellarTx: null,
    servedPayload: null,
  });
}

function lzReceiveFee(): string | undefined {
  return state.builtTxs.find((tx) => tx.method === "lz_receive")?.fee;
}

describe("server retry during a fee surge", () => {
  beforeEach(() => {
    state.invoices.clear();
    state.kv.clear();
    state.xlmBalance = "25.0000000";
    state.builtTxs.length = 0;
    state.preparedTxs.length = 0;
    state.sentTxs.length = 0;
    state.serverCalls.length = 0;
    state.inboundHash = PAYLOAD_HASH;
    state.feeStatsMax = "200000";
    state.feeStatsError = false;
    state.sentLzReceive = false;
    state.scanMessages = [scanMessage()];
    fetchMock.mockClear();
    kmsCreateSigner.mockReset();
    kmsSignTransaction.mockReset();
    kmsCreateSigner.mockImplementation(async () => ({
      publicKey: SELLER,
      source: "aws-kms",
      signTransaction: kmsSignTransaction,
    }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("STELLAR_RETRY_SECRET", "SVALID");
    vi.stubEnv("STELLAR_RETRY_KMS_KEY_ID", "");
    vi.stubEnv("STELLAR_DEPLOY_SECRET", "SOWNER");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("bids the inclusion fee, sends lz_receive, and serves the same invoice", async () => {
    seedProofReceivedInvoice();

    const result = await retryInvoiceDelivery({ invoiceId: INVOICE_ID, baseUrl: BASE_URL });

    expect(result).toMatchObject({
      ok: true,
      delivered: true,
      served: true,
      alreadyDelivered: false,
      reason: "delivered",
      invoiceId: INVOICE_ID,
      baseTx: BASE_TX,
      stellarTx: STELLAR_TX,
      lzGuid: GUID,
      body: { report: "live horizon data" },
    });
    expect(lzReceiveFee()).toBe("200000");
    expect(state.preparedTxs).toHaveLength(1);
    expect((state.preparedTxs[0] as { ops: { method?: string }[] }).ops[0]?.method).toBe("lz_receive");
    expect(state.sentTxs).toHaveLength(1);
    expect(state.serverCalls).toContain("simulate:inbound_payload_hash");
    expect(state.serverCalls).toContain("prepareTransaction");
    expect(state.serverCalls).toContain("sendTransaction");
    expect(state.invoices.get(INVOICE_ID)?.lzGuid).toBe(GUID);

    const serveCall = fetchMock.mock.calls.find((call) =>
      String(call[0]).endsWith("/api/premium/asset-report"),
    );
    expect(serveCall).toBeTruthy();
    expect(String(serveCall?.[0])).toBe(`${BASE_URL}/api/premium/asset-report`);
    const headers = new Headers((serveCall?.[1] as RequestInit | undefined)?.headers);
    const proof = decodeProof(headers.get(PAYMENT_SIGNATURE_HEADER) as string);
    expect(proof.payload).toEqual({ invoiceId: INVOICE_ID, txHash: BASE_TX });
  });

  it("caps the inclusion fee bid at 2 XLM by default", async () => {
    seedProofReceivedInvoice();
    state.feeStatsMax = "999999999999";

    const result = await retryDeliveryByTx({
      baseTx: BASE_TX,
      expectedInvoiceId: INVOICE_ID,
      expectedSeller: SELLER,
      expectedPrice6: 250_000n,
    });

    expect(result).toMatchObject({ ok: true, delivered: true, reason: "delivered" });
    expect(lzReceiveFee()).toBe("20000000");
  });

  it("uses RETRY_MAX_FEE_XLM as the per-retry fee cap", async () => {
    seedProofReceivedInvoice();
    state.feeStatsMax = "999999999999";
    vi.stubEnv("RETRY_MAX_FEE_XLM", "0.5");
    vi.stubEnv("RETRY_DAILY_SPEND_XLM", "5");

    const result = await retryDeliveryByTx({
      baseTx: BASE_TX,
      expectedInvoiceId: INVOICE_ID,
      expectedSeller: SELLER,
      expectedPrice6: 250_000n,
    });

    expect(result).toMatchObject({ ok: true, delivered: true, reason: "delivered" });
    expect(lzReceiveFee()).toBe("5000000");
  });

  it("does not send lz_receive when the executor is at or below its XLM reserve", async () => {
    seedProofReceivedInvoice();
    state.xlmBalance = "5.0000000";

    const result = await retryInvoiceDelivery({ invoiceId: INVOICE_ID, baseUrl: BASE_URL });

    expect(result).toMatchObject({ ok: false, delivered: false, reason: "budget_limited" });
    expect(result.message).toContain("reserve");
    expect(state.builtTxs.filter((tx) => tx.method === "lz_receive")).toHaveLength(0);
    expect(state.sentTxs).toHaveLength(0);
    expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith("/api/premium/asset-report"))).toBe(false);
  });

  it("does not send lz_receive when the daily attempt cap is reached", async () => {
    seedProofReceivedInvoice();
    vi.stubEnv("RETRY_DAILY_ATTEMPTS", "1");
    state.kv.set(
      "retry_budget",
      JSON.stringify({
        day: new Date().toISOString().slice(0, 10),
        attempts: 1,
        spentStroops: "0",
      }),
    );

    const result = await retryInvoiceDelivery({ invoiceId: INVOICE_ID, baseUrl: BASE_URL });

    expect(result).toMatchObject({ ok: false, delivered: false, reason: "budget_limited" });
    expect(result.message).toContain("Daily retry attempt limit");
    expect(state.builtTxs.filter((tx) => tx.method === "lz_receive")).toHaveLength(0);
    expect(state.sentTxs).toHaveLength(0);
  });

  it("falls back to the base fee when fee stats fail", async () => {
    seedProofReceivedInvoice();
    state.feeStatsError = true;

    const result = await retryDeliveryByTx({
      baseTx: BASE_TX,
      expectedInvoiceId: INVOICE_ID,
      expectedSeller: SELLER,
      expectedPrice6: 250_000n,
    });

    expect(result).toMatchObject({ ok: true, delivered: true, reason: "delivered" });
    expect(lzReceiveFee()).toBe("100");
  });

  it("does not send lz_receive when the Scan proof hash does not match EndpointV2", async () => {
    seedProofReceivedInvoice();
    state.inboundHash = "99".repeat(32);

    const result = await retryInvoiceDelivery({ invoiceId: INVOICE_ID, baseUrl: BASE_URL });

    expect(result).toMatchObject({ ok: false, delivered: false, reason: "invalid" });
    expect(result.message).toContain("Payload hash mismatch");
    expect(lzReceiveFee()).toBeUndefined();
    expect(state.sentTxs).toHaveLength(0);
    expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith("/api/premium/asset-report"))).toBe(false);
  });

  it("does not use the settlement owner key when the retry executor key is missing", async () => {
    seedProofReceivedInvoice();
    vi.stubEnv("STELLAR_RETRY_SECRET", "");
    vi.stubEnv("STELLAR_RETRY_KMS_KEY_ID", "");

    const result = await retryInvoiceDelivery({ invoiceId: INVOICE_ID, baseUrl: BASE_URL });

    expect(result).toMatchObject({ ok: false, delivered: false, reason: "not_configured" });
    expect(result.message).toContain("STELLAR_RETRY_SECRET");
    expect(state.builtTxs).toHaveLength(0);
    expect(state.sentTxs).toHaveLength(0);
  });

  it("prefers STELLAR_RETRY_KMS_KEY_ID and signs lz_receive with the KMS signer", async () => {
    seedProofReceivedInvoice();
    const keyId = "arn:aws:kms:us-east-1:111122223333:key/retry-test";
    vi.stubEnv("STELLAR_RETRY_KMS_KEY_ID", keyId);

    const result = await retryInvoiceDelivery({ invoiceId: INVOICE_ID, baseUrl: BASE_URL });

    expect(result).toMatchObject({ ok: true, delivered: true, served: true, reason: "delivered" });
    expect(kmsCreateSigner).toHaveBeenCalledWith({ keyId });
    expect(kmsSignTransaction).toHaveBeenCalledTimes(1);
    expect(kmsSignTransaction.mock.calls[0]?.[0]).toBe(state.sentTxs[0]);
  });

  it("does not fall back to STELLAR_RETRY_SECRET when KMS signer setup fails", async () => {
    seedProofReceivedInvoice();
    vi.stubEnv("STELLAR_RETRY_KMS_KEY_ID", "arn:aws:kms:us-east-1:111122223333:key/retry-test");
    kmsCreateSigner.mockRejectedValueOnce(new Error("KMS AccessDenied"));

    const result = await retryDeliveryByTx({
      baseTx: BASE_TX,
      expectedInvoiceId: INVOICE_ID,
      expectedSeller: SELLER,
      expectedPrice6: 250_000n,
    });

    expect(result).toMatchObject({ ok: false, delivered: false, reason: "not_configured" });
    expect(result.message).toContain("STELLAR_RETRY_KMS_KEY_ID");
    expect(result.message).toContain("KMS AccessDenied");
    expect(state.builtTxs).toHaveLength(0);
    expect(kmsSignTransaction).not.toHaveBeenCalled();
  });

  it("returns a signing failure without sending when the KMS signer throws", async () => {
    seedProofReceivedInvoice();
    vi.stubEnv("STELLAR_RETRY_KMS_KEY_ID", "arn:aws:kms:us-east-1:111122223333:key/retry-test");
    kmsSignTransaction.mockRejectedValueOnce(new Error("KMS denied signing"));

    const result = await retryDeliveryByTx({
      baseTx: BASE_TX,
      expectedInvoiceId: INVOICE_ID,
      expectedSeller: SELLER,
      expectedPrice6: 250_000n,
    });

    expect(result).toMatchObject({ ok: false, delivered: false, reason: "delivery_failed" });
    expect(result.message).toContain("lz_receive signing failed");
    expect(result.message).toContain("KMS denied signing");
    expect(state.sentTxs).toHaveLength(0);
  });

  it("skips lz_receive when the invoice is already settled on Stellar", async () => {
    seedProofReceivedInvoice();
    state.sentLzReceive = true;

    const result = await retryDeliveryByTx({
      baseTx: BASE_TX,
      expectedInvoiceId: INVOICE_ID,
      expectedSeller: SELLER,
      expectedPrice6: 250_000n,
    });

    expect(result).toMatchObject({ ok: true, alreadyDelivered: true, reason: "already_paid" });
    expect(lzReceiveFee()).toBeUndefined();
  });
});
