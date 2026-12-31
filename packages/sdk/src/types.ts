/** Shared SDK types. Amounts are bigint in raw token units; API edges use decimal strings. */

export type Hex = `0x${string}`;

export type InvoiceStatus = "challenged" | "proof_received" | "paid" | "served" | "failed";

export interface Deployment {
  network: string;
  arbitrumSepolia: {
    chainId: number;
    eid: number;
    endpointV2: string;
    usdc: string;
    router: string;
    optionsHex: string;
    /** v2: 2-of-2 multisig that owns the router and gates refunds/owner calls. */
    ownerMultisig?: string;
    owner2?: string;
    multisigThreshold?: number;
    multisigOwners?: string[];
    verification?: {
      router?: string;
      ownerMultisig?: string;
    };
  };
  stellar: {
    rpcUrl: string;
    networkPassphrase: string;
    eid: number;
    endpointV2: string;
    usdcSac: string;
    usdcIssuer?: string;
    settlement: string;
    settlementPeerBytes32: string;
    seller: string;
    evmRouterPeerBytes32: string;
  };
  demo: {
    price6: string;
    price7: string;
    vaultTarget7: string;
  };
}

export interface Invoice {
  id: string;
  resource: string;
  seller: string;
  price6: string;
  price7: string;
  status: InvoiceStatus;
  createdAt: number;
  proofAt: number | null;
  paidAt: number | null;
  servedAt: number | null;
  baseTx: string | null;
  lzGuid: string | null;
  stellarTx: string | null;
  servedPayload: string | null;
}

export type InvoicePatch = Partial<Omit<Invoice, "id">>;

/** Async invoice book used by the seller middleware. SQLite and Postgres both implement it. */
export interface InvoiceStore {
  createInvoice(invoice: Invoice): Promise<void>;
  getInvoice(id: string): Promise<Invoice | undefined>;
  updateInvoice(id: string, patch: InvoicePatch): Promise<void>;
  /** Optional: delete unpaid invoices created before `before` (unix seconds). Returns the row count removed. */
  pruneUnpaidInvoices?(before: number): Promise<number>;
  /** Optional: count invoices created at or after `since` (unix seconds). */
  countInvoicesSince?(since: number): Promise<number>;
}

export interface Payment {
  invoiceId: string;
  seller: string;
  amount7: bigint;
  payer: string;
  settledAt: number;
}

/** Stellar reads used by the seller. The proof is only a hint; these reads decide. */
export interface PassportChainReader {
  isPaid(invoiceId: string): Promise<boolean>;
  getPayment(invoiceId: string): Promise<Payment | null>;
  /** Optional: Stellar tx hash that settled this invoice (from the settlement event). */
  settlementTx?(invoiceId: string): Promise<string | null>;
}

export interface PassportHandlerResult {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface PassportHandlerContext {
  invoiceId: string;
  payment: Payment;
}
