import Link from "next/link";
import { notFound } from "next/navigation";
import RetryDeliveryButton from "@/components/RetryDeliveryButton";
import { SiteFooter, SiteHeader } from "@/components/SiteHeader";
import { getInvoiceDb } from "@/lib/db";
import { formatUnits, isoTime, shortHex } from "@/lib/format";
import { links } from "@/lib/links";
import { buildReceipt, prepareReceipt, type PaymentPath } from "@/lib/receipt";

export const dynamic = "force-dynamic";

function statusTitle(status: string, path: PaymentPath): string {
  if (status === "served") return "Paid and served";
  if (status === "paid") return path === "exact" ? "Paid on Stellar" : "Paid on Arbitrum";
  if (status === "proof_received") return "Payment proven";
  if (status === "failed") return "Payment failed";
  return "Waiting for payment";
}

function statusNote(status: string, path: PaymentPath): string {
  if (path === "exact") {
    if (status === "served") {
      return "The API returned the report after the x402 facilitator settled the payment on Stellar.";
    }
    if (status === "paid") return "The x402 facilitator settled the payment on Stellar. This path does not use PassportSettlement.";
  }
  if (status === "served") return "The API returned the report after Stellar confirmed the payment.";
  if (status === "paid") return "Payment arrived on Arbitrum. Waiting for Stellar settlement.";
  if (status === "proof_received") return "The payment is proven on Arbitrum, but LayerZero delivery to Stellar is delayed. Do not pay again. Retry delivery for this same invoice, or run npm run retry-lz -- --invoice <invoiceId> on the server.";
  if (status === "failed") return "The API did not return the report for this invoice.";
  return "The API returned HTTP 402 for this request. No payment arrived.";
}

function pathLabel(path: PaymentPath): string {
  if (path === "exact") return "Standard x402 exact (Stellar facilitator)";
  if (path === "passport") return "Passport cross-chain (Arbitrum to Stellar)";
  return "No payment recorded yet";
}

export default async function ReceiptPage({ params }: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = await params;
  const invoice = await getInvoiceDb().getInvoice(invoiceId.toLowerCase());

  if (!invoice) notFound();

  const receipt = buildReceipt(await prepareReceipt(invoice));
  const amount = `${formatUnits(BigInt(receipt.amount6), 6, 2)} USDC`;

  return (
    <>
      <SiteHeader />
      <main className="wrap receipt-page">
        <div className="receipt-wrap">
          <article className="receipt-ticket">
            <div className="ticket-head">
              <span>Passport 402 testnet</span>
              <span className="code">{shortHex(receipt.invoiceId, 8, 6)}</span>
            </div>
            <div className="receipt-body">
              <div className="receipt-status-row">
                <div>
                  <span className="big-status">{statusTitle(receipt.status, receipt.path)}</span>
                  <p>{statusNote(receipt.status, receipt.path)}</p>
                </div>
              </div>

              {receipt.status === "proof_received" ? <RetryDeliveryButton invoiceId={receipt.invoiceId} /> : null}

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
                  <span className="k">Amount</span>
                  <span className="v">
                    {amount}. Price is {receipt.amount6} with 6 decimals and {receipt.amount7} with 7 decimals.
                  </span>
                </div>
                <div className="kv">
                  <span className="k">Seller</span>
                  <span className="v">{receipt.seller}</span>
                </div>
                <div className="kv">
                  <span className="k">Created</span>
                  <span className="v">{isoTime(receipt.createdAt)}</span>
                </div>
                <div className="kv">
                  <span className="k">Paid</span>
                  <span className="v">{isoTime(receipt.paidAt)}</span>
                </div>
                <div className="kv">
                  <span className="k">Served</span>
                  <span className="v">{isoTime(receipt.servedAt)}</span>
                </div>
                {receipt.path !== "exact" ? (
                  <div className="kv">
                    <span className="k">Arbitrum tx</span>
                    <span className="v">{receipt.baseTx ?? "Not recorded"}</span>
                  </div>
                ) : null}
                {receipt.lzGuid ? (
                  <div className="kv">
                    <span className="k">LayerZero GUID</span>
                    <span className="v">{receipt.lzGuid}</span>
                  </div>
                ) : null}
                <div className="kv">
                  <span className="k">Stellar tx</span>
                  <span className="v">
                    {receipt.stellarTx ??
                      (receipt.path === "exact"
                        ? "Not recorded"
                        : "Not recorded (settled state is read from the contract)")}
                  </span>
                </div>
              </div>

              <div className="receipt-links">
                {receipt.links.base ? (
                  <a className="btn btn-sm" href={receipt.links.base} target="_blank" rel="noreferrer">
                    Arbiscan
                  </a>
                ) : null}
                {receipt.links.lzScan ? (
                  <a className="btn btn-sm" href={receipt.links.lzScan} target="_blank" rel="noreferrer">
                    LayerZero Scan
                  </a>
                ) : null}
                {receipt.links.stellar ? (
                  <a className="btn btn-sm" href={receipt.links.stellar} target="_blank" rel="noreferrer">
                    Stellar Expert
                  </a>
                ) : null}
                <a className="btn btn-sm btn-lime" href={links.receiptApi(receipt.invoiceId)}>
                  Receipt JSON
                </a>
                <Link className="btn btn-sm" href={`/verify?invoice=${receipt.invoiceId}`}>
                  Verify invoice
                </Link>
              </div>

              {receipt.payload ? (
                <>
                  <span className="receipt-label">Served payload</span>
                  <pre className="receipt-payload">{JSON.stringify(receipt.payload, null, 2)}</pre>
                </>
              ) : null}
            </div>
          </article>

          <div style={{ display: "flex", gap: 12, marginTop: 26, flexWrap: "wrap" }}>
            <Link className="btn" href="/dashboard">
              Back to dashboard
            </Link>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
