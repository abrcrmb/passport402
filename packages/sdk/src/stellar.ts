/**
 * Stellar testnet reads for PassportSettlement (simulation only, no signing).
 * The seller trusts is_paid / get_payment from these reads, never a header.
 */
import {
  BASE_FEE,
  Contract,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  rpc,
  type Transaction,
} from "@stellar/stellar-sdk";
import type { Deployment, PassportChainReader, Payment } from "./types.ts";

export interface StellarConfig {
  owner: string;
  usdc: string;
  evmEid: number;
  evmRouter: string;
  maxInvoiceAmount7: bigint;
  minInvoiceAmount7: bigint;
}

export interface StellarReader extends PassportChainReader {
  vaultBalance(): Promise<bigint>;
  readConfig(): Promise<StellarConfig>;
  settlementTx(invoiceId: string): Promise<string | null>;
}

export interface StellarReaderOptions {
  rpcUrl: string;
  networkPassphrase: string;
  settlement: string;
  usdcSac: string;
  /** Existing Stellar account used as the simulation source. Default: deployment seller. */
  sourceAddress?: string;
}

function invoiceIdScVal(invoiceId: string): ReturnType<typeof nativeToScVal> {
  const hex = invoiceId.startsWith("0x") || invoiceId.startsWith("0X") ? invoiceId.slice(2) : invoiceId;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("invoiceId must be 32 bytes of hex.");
  }
  return nativeToScVal(Buffer.from(hex, "hex"), { type: "bytes" });
}

function hexFromNative(value: unknown, bytes: number): string {
  if (Buffer.isBuffer(value)) return `0x${value.toString("hex")}`;
  if (value instanceof Uint8Array) return `0x${Buffer.from(value).toString("hex")}`;
  if (typeof value === "string") {
    const hex = value.startsWith("0x") ? value.slice(2) : value;
    if (hex.length === bytes * 2) return `0x${hex.toLowerCase()}`;
  }
  throw new Error("Unexpected byte value from Stellar simulation.");
}

export function createStellarReader(options: StellarReaderOptions): StellarReader {
  const source = options.sourceAddress;
  if (!source) {
    throw new Error("A Stellar source account is needed for read simulations.");
  }
  const server = new rpc.Server(options.rpcUrl, { allowHttp: options.rpcUrl.startsWith("http://") });

  async function simulate(
    contractId: string,
    method: string,
    args: ReturnType<typeof nativeToScVal>[],
  ): Promise<unknown> {
    const account = await server.getAccount(source as string);
    const tx: Transaction = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: options.networkPassphrase,
    })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(30)
      .build();
    const simulation = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(simulation)) {
      throw new Error(`Stellar simulation failed for ${method}: ${simulation.error}`);
    }
    const retval = simulation.result?.retval;
    if (!retval) throw new Error(`Stellar simulation returned no value for ${method}.`);
    return scValToNative(retval);
  }

  return {
    async isPaid(invoiceId: string): Promise<boolean> {
      const value = await simulate(options.settlement, "is_paid", [invoiceIdScVal(invoiceId)]);
      return value === true;
    },

    async getPayment(invoiceId: string): Promise<Payment | null> {
      const value = await simulate(options.settlement, "get_payment", [invoiceIdScVal(invoiceId)]);
      if (value === null || value === undefined) return null;
      const record = value as {
        invoice_id?: unknown;
        seller?: unknown;
        amount7?: unknown;
        payer?: unknown;
        settled_at?: unknown;
      };
      return {
        invoiceId: hexFromNative(record.invoice_id, 32),
        seller: String(record.seller),
        amount7: BigInt(record.amount7 as bigint | number | string),
        payer: hexFromNative(record.payer, 20),
        settledAt: Number(record.settled_at ?? 0),
      };
    },

    async vaultBalance(): Promise<bigint> {
      const value = await simulate(options.settlement, "vault_balance", []);
      return BigInt(value as bigint | number | string);
    },

    async settlementTx(invoiceId: string): Promise<string | null> {
      const wanted = invoiceId.toLowerCase();
      const latest = await server.getLatestLedger();
      const startLedger = Math.max(1, latest.sequence - 500);
      const response = await server.getEvents({
        startLedger,
        filters: [{ type: "contract", contractIds: [options.settlement] }],
        limit: 200,
      });
      for (const event of response.events) {
        if (event.topic.length < 2) continue;
        const name = scValToNative(event.topic[0]);
        if (name !== "payment_settled") continue;
        if (hexFromNative(scValToNative(event.topic[1]), 32) === wanted) return event.txHash;
      }
      return null;
    },

    async readConfig(): Promise<StellarConfig> {
      const value = (await simulate(options.settlement, "get_config", [])) as Record<string, unknown>;
      return {
        owner: String(value.owner),
        usdc: String(value.usdc),
        evmEid: Number(value.evm_eid),
        evmRouter: hexFromNative(value.evm_router, 32),
        maxInvoiceAmount7: BigInt(value.max_invoice_amount7 as bigint | number | string),
        minInvoiceAmount7: BigInt(value.min_invoice_amount7 as bigint | number | string),
      };
    },
  };
}

export function createStellarReaderFromDeployment(
  deployment: Deployment,
  sourceAddress?: string,
): StellarReader {
  return createStellarReader({
    rpcUrl: process.env.STELLAR_RPC_URL || deployment.stellar.rpcUrl,
    networkPassphrase: deployment.stellar.networkPassphrase,
    settlement: deployment.stellar.settlement,
    usdcSac: deployment.stellar.usdcSac,
    sourceAddress: sourceAddress ?? deployment.stellar.seller,
  });
}
