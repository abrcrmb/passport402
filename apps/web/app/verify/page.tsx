import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/SiteHeader";
import { getInvoiceDb } from "@/lib/db";
import { deployment } from "@/lib/deployment";
import { formatUnits, isoTime, shortHex } from "@/lib/format";
import { links } from "@/lib/links";
import { buildReceipt, type PaymentPath, type Receipt } from "@/lib/receipt";
import {
  createStellarReaderFromDeployment,
  normalizeInvoiceId,
  verifyInvoiceOnChain,
  type InvoiceVerification,
} from "@passport402/sdk/stellar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function VerifyResult({ verification }: { verification: InvoiceVerification }) {
  const payment = verification.payment;
  const statusLabel = verification.paid
    ? "Paid on Stellar"
    : verification.isPaid
      ? "Payment flag only"
      : "Not paid on Stellar";
  const statusTitle = verification.paid
    ? "Payment confirmed on Stellar"
    : verification.isPaid
      ? "Payment flag is true, but no payment record was returned"
      : "No payment found on Stellar";
  const statusNote = verification.paid
    ? "PassportSettlement.is_paid(invoiceId) is true and get_payment(invoiceId) returned a payment record."
    : verification.isPaid
      ? "is_paid(invoiceId) returned true, but get_payment(invoiceId) returned no record. Treat this as not confirmed."
      : "PassportSettlement.is_paid(invoiceId) is false and get_payment(invoiceId) returned no payment record.";

  return (
    <article className="receipt-ticket" aria-live="polite">
      <div className="ticket-head">
        <span>Stellar verification</span>
        <span className="code">{shortHex(verification.invoiceId, 8, 6)}</span>
      </div>
      <div className="receipt-body">
        <div className="receipt-status-row">
          <div>
            <span className="verify-label">Direct contract read</span>
            <span className={`big-status ${verification.paid ? "verify-paid" : "verify-unpaid"}`}>
              {statusTitle}
            </span>
            <p>{statusNote}</p>
          </div>
          <span className={`status-badge ${verification.paid ? "served" : "failed"}`}>{statusLabel}</span>
        </div>

        <div className="kv-list">
          <div className="kv">
            <span className="k">Invoice ID</span>
            <span className="v">{verification.invoiceId}</span>
          </div>
          <div className="kv">
            <span className="k">Settlement contract</span>
            <span className="v">
              <a className="text-link mono" href={links.stellarContract(verification.settlement)} target="_blank" rel="noreferrer">
                {verification.settlement}
              </a>
            </span>
          </div>
          <div className="kv">
            <span className="k">Network</span>
            <span className="v">{verification.network} (Stellar testnet)</span>
          </div>
          <div className="kv">
            <span className="k">is_paid(invoiceId)</span>
            <span className="v">{String(verification.isPaid)}</span>
          </div>
          <div className="kv">
            <span className="k">get_payment(invoiceId)</span>
            <span className="v">{payment ? "Payment record found" : "No payment record"}</span>
          </div>
          {payment ? (
            <>
              <div className="kv">
                <span className="k">Seller</span>
                <span className="v">{payment.seller}</span>
              </div>
              <div className="kv">
                <span className="k">Amount</span>
                <span className="v">
                  {formatUnits(payment.amount7, 7, 7)} USDC ({payment.amount7.toString()} raw, 7 decimals)
                </span>
              </div>
              <div className="kv">
                <span className="k">Payer</span>
                <span className="v">{payment.payer}</span>
              </div>
              <div className="kv">
                <span className="k">Settled at</span>
                <span className="v">{isoTime(payment.settledAt)}</span>
              </div>
            </>
          ) : null}
          <div className="kv">
            <span className="k">Settlement tx</span>
            <span className="v">
              {verification.settlementTx ? (
                <a className="text-link mono" href={links.stellarTx(verification.settlementTx)} target="_blank" rel="noreferrer">
                  {verification.settlementTx}
                </a>
              ) : (
                "Not found in recent contract events"
              )}
            </span>
          </div>
          <div className="kv">
            <span className="k">Checked at</span>
            <span className="v">{verification.checkedAt}</span>
          </div>
        </div>

        <div className="receipt-links">
          <a className="btn btn-sm" href={links.stellarContract(verification.settlement)} target="_blank" rel="noreferrer">
            Stellar contract
          </a>
          {verification.settlementTx ? (
            <a className="btn btn-sm" href={links.stellarTx(verification.settlementTx)} target="_blank" rel="noreferrer">
              Stellar Expert tx
            </a>
          ) : null}
          <Link className="btn btn-sm" href="/verify">
            Verify another invoice
          </Link>
        </div>

        <p className="verify-note">
          This card reads the Stellar settlement contract for cross-chain `passport` payments. It does not trust payment
          headers or Arbitrum state.
        </p>
      </div>
    </article>
  );
}

function pathLabel(path: PaymentPath): string {
  if (path === "exact") return "Standard x402 exact (Stellar facilitator)";
  if (path === "passport") return "Passport cross-chain (Arbitrum to Stellar)";
  return "No payment recorded yet";
}

function ReceiptRecord({ receipt }: { receipt: Receipt }) {
  const exact = receipt.path === "exact";
  return (
    <article className="receipt-ticket" aria-live="polite">
      <div className="ticket-head">
        <span>{exact ? "x402 exact payment record" : "Seller receipt record"}</span>
        <span className="code">{shortHex(receipt.invoiceId, 8, 6)}</span>
      </div>
      <div className="receipt-body">
        <div className="receipt-status-row">
          <div>
            <span className="verify-label">Payment path</span>
            <span className={`big-status ${receipt.stellarTx ? "verify-paid" : "verify-unpaid"}`}>
              {pathLabel(receipt.path)}
            </span>
            <p>
              {exact
                ? "The x402 facilitator settled this payment directly on Stellar. PassportSettlement does not record exact payments, so this card reads the seller receipt database, not the settlement contract."
                : "This stored receipt comes from the seller database. Use the contract card above to confirm Stellar payment."}
            </p>
          </div>
          <span className={`status-badge ${receipt.status === "served" ? "served" : "failed"}`}>
            {receipt.status}
          </span>
        </div>

        <div className="kv-list">
          <div className="kv">
            <span className="k">Invoice ID</span>
            <span className="v">{receipt.invoiceId}</span>
          </div>
          <div className="kv">
            <span className="k">Payment path</span>
            <span className="v">{pathLabel(receipt.path)}</span>
          </div>
          <div className="kv">
            <span className="k">Resource</span>
            <span className="v">{receipt.resource}</span>
          </div>
          <div className="kv">
            <span className="k">Seller</span>
            <span className="v">{receipt.seller}</span>
          </div>
          <div className="kv">
            <span className="k">Amount</span>
            <span className="v">{formatUnits(BigInt(receipt.amount7), 7, 7)} USDC</span>
          </div>
          <div className="kv">
            <span className="k">Paid</span>
            <span className="v">{isoTime(receipt.paidAt)}</span>
          </div>
          <div className="kv">
            <span className="k">Served</span>
            <span className="v">{isoTime(receipt.servedAt)}</span>
          </div>
          <div className="kv">
            <span className="k">Stellar tx</span>
            <span className="v">
              {receipt.stellarTx ? (
                <a className="text-link mono" href={links.stellarTx(receipt.stellarTx)} target="_blank" rel="noreferrer">
                  {receipt.stellarTx}
                </a>
              ) : (
                "Not recorded"
              )}
            </span>
          </div>
          {receipt.baseTx ? (
            <div className="kv">
              <span className="k">Arbitrum tx</span>
              <span className="v">
                <a className="text-link mono" href={links.arbTx(receipt.baseTx)} target="_blank" rel="noreferrer">
                  {receipt.baseTx}
                </a>
              </span>
            </div>
          ) : null}
        </div>

        <div className="receipt-links">
          <a className="btn btn-sm" href={links.receiptApi(receipt.invoiceId)}>
            Receipt JSON
          </a>
          {receipt.links.stellar ? (
            <a className="btn btn-sm" href={receipt.links.stellar} target="_blank" rel="noreferrer">
              Stellar Expert tx
            </a>
          ) : null}
          <Link className="btn btn-sm" href={`/receipt/${receipt.invoiceId}`}>
            Receipt page
          </Link>
        </div>
      </div>
    </article>
  );
}

export default async function VerifyPage({
  searchParams,
}: {
  searchParams: Promise<{ invoice?: string | string[] }>;
}) {
  const params = await searchParams;
  const raw = firstParam(params.invoice).trim();
  let verification: InvoiceVerification | null = null;
  let receipt: Receipt | null = null;
  let error: string | null = null;

  if (raw) {
    let normalized: string | null = null;
    try {
      normalized = normalizeInvoiceId(raw);
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
    if (normalized) {
      try {
        const invoice = await getInvoiceDb().getInvoice(normalized);
        if (invoice) receipt = buildReceipt(invoice);
      } catch {
        receipt = null;
      }
      // Exact payments settle directly on Stellar and are not stored in PassportSettlement.
      if (receipt?.path !== "exact") {
        try {
          const reader = createStellarReaderFromDeployment(deployment, deployment.stellar.seller);
          verification = await verifyInvoiceOnChain(normalized, reader, {
            settlement: deployment.stellar.settlement,
          });
        } catch (caught) {
          error = caught instanceof Error ? caught.message : String(caught);
        }
      }
    }
  }

  return (
    <>
      <SiteHeader />
      <div className="page-head">
        <div className="wrap">
          <h1>Verify a payment.</h1>
          <p className="lead">
            Check any invoice ID on Stellar testnet. This page reads PassportSettlement for cross-chain `passport`
            payments and the seller receipt record for x402 `exact` payments. No login or wallet. Testnet only — test
            USDC.
          </p>
        </div>
      </div>
      <main className="wrap receipt-page">
        <div className="receipt-wrap verify-stack">
          <section className="panel">
            <div className="panel-head">
              <span>Check an invoice on Stellar</span>
              <span className="count">No wallet</span>
            </div>
            <form className="verify-form" method="get" action="/verify">
              <label htmlFor="invoice">Invoice ID</label>
              <div className="verify-form-row">
                <input
                  id="invoice"
                  className="verify-input"
                  name="invoice"
                  type="text"
                  defaultValue={raw}
                  placeholder="0x… (64 hex characters)"
                  autoComplete="off"
                  spellCheck={false}
                />
                <button className="btn btn-primary" type="submit">
                  Verify on Stellar
                </button>
              </div>
              <p className="verify-help">
                Accepts a 32-byte invoice ID with or without 0x. The check calls{" "}
                <code className="mono">is_paid(invoiceId)</code> and <code className="mono">get_payment(invoiceId)</code>{" "}
                on <code className="mono">{deployment.stellar.settlement}</code> through Stellar testnet RPC.
              </p>
            </form>
          </section>

          {error ? (
            <section className="panel" role="alert">
              <div className="panel-head">
                <span>Could not verify this invoice</span>
                <span className="count">Stellar RPC read failed</span>
              </div>
              <div className="verify-error-box">{error}</div>
            </section>
          ) : null}

          {verification ? <VerifyResult verification={verification} /> : null}
          {receipt ? <ReceiptRecord receipt={receipt} /> : null}

          {!raw && !error ? (
            <section className="panel">
              <div className="panel-head">
                <span>What this checks</span>
                <span className="count">Stellar is the source of truth</span>
              </div>
              <div className="verify-body">
                <p className="verify-copy">
                  Enter an invoice ID from a receipt or payment proof. For cross-chain `passport` payments, the page asks
                  the Stellar settlement contract whether the invoice is paid and returns the stored payment record. For
                  standard x402 `exact` payments, which do not use PassportSettlement, the page shows the seller receipt
                  record and its Stellar transaction. No login and no wallet are needed.
                </p>
                <p className="verify-copy">
                  Try a known paid testnet invoice:{" "}
                  <Link className="text-link mono" href="/verify?invoice=0xf3b6a101565b44e53ebb4b62cefc46a84d12b543753b9a5f7a7166219c9e731e">
                    0xf3b6a101…9c9e731e
                  </Link>
                  . The same check is available from the CLI:
                  <code className="verify-cli">npm run passport-verify -- &lt;invoiceId&gt;</code>
                </p>
              </div>
            </section>
          ) : null}
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
