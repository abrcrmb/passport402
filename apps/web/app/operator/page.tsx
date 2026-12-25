import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import OperatorRetryButton from "@/components/OperatorRetryButton";
import { SiteFooter, SiteHeader } from "@/components/SiteHeader";
import { isoTime } from "@/lib/format";
import { isOperatorAuthorized } from "@/lib/operator-auth";
import { listProofReceivedInvoices } from "@/lib/operator";

export const dynamic = "force-dynamic";

export default async function OperatorPage() {
  const requestHeaders = await headers();
  // The proxy already returns 401; this is a second gate if the page is reached directly.
  if (!isOperatorAuthorized(requestHeaders)) notFound();

  const invoices = listProofReceivedInvoices();

  return (
    <>
      <SiteHeader cta={false} />
      <div className="page-head">
        <div className="wrap">
          <h1>Operator: pending payments.</h1>
          <p className="lead">
            Proof-received invoices that still need Stellar delivery. Retries use the dedicated retry
            executor and never pay on Arbitrum again.
          </p>
        </div>
      </div>
      <main className="wrap dash">
        <section className="panel" aria-label="Proof-received invoices">
          <div className="panel-head">
            <span>Proof-received invoices</span>
            <span className="count">{invoices.length} waiting</span>
          </div>
          {invoices.length === 0 ? (
            <div className="empty">No proof_received invoices.</div>
          ) : (
            <div className="operator-list">
              {invoices.map((invoice) => (
                <article className="operator-item" key={invoice.invoiceId}>
                  <div className="operator-head">
                    <span className="status-badge proof_received">proof received</span>
                    <span className="operator-id">{invoice.invoiceId}</span>
                    <span className="operator-time">{invoice.createdAtIso}</span>
                  </div>
                  <div className="operator-meta">
                    <span>Proven</span>
                    <span>{invoice.proofAtIso}</span>
                    <span>Resource</span>
                    <span>{invoice.resource}</span>
                    <span>Amount</span>
                    <span>{(Number(invoice.price6) / 1_000_000).toFixed(2)} USDC</span>
                    <span>Arbitrum tx</span>
                    <span className="operator-id">{invoice.baseTx ?? "Not recorded"}</span>
                    <span>Last retry</span>
                    <span>
                      {invoice.lastRetry
                        ? `${isoTime(invoice.lastRetry.at)} · ${invoice.lastRetry.source} · ${invoice.lastRetry.reason}`
                        : "No retry recorded yet."}
                    </span>
                    <span>Retry message</span>
                    <span className="operator-retry-note">
                      {invoice.lastRetry ? invoice.lastRetry.message : "—"}
                    </span>
                  </div>
                  <div className="operator-actions">
                    <OperatorRetryButton invoiceId={invoice.invoiceId} />
                    <Link className="btn btn-sm" href={invoice.links.receiptPage}>
                      Open receipt
                    </Link>
                    {invoice.links.base ? (
                      <a className="btn btn-sm" href={invoice.links.base} target="_blank" rel="noreferrer">
                        Arbiscan
                      </a>
                    ) : null}
                    {invoice.links.lzScan ? (
                      <a className="btn btn-sm" href={invoice.links.lzScan} target="_blank" rel="noreferrer">
                        LayerZero Scan
                      </a>
                    ) : null}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
