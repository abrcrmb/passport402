import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import OperatorRetryButton from "@/components/OperatorRetryButton";
import OperatorTestAlertButton from "@/components/OperatorTestAlertButton";
import { SiteFooter, SiteHeader } from "@/components/SiteHeader";
import { readBackgroundRetryStatus } from "@/lib/background-retry";
import { formatUnits, isoTime } from "@/lib/format";
import { isOperatorAuthorized } from "@/lib/operator-auth";
import { listProofReceivedInvoices } from "@/lib/operator";
import { getRetryBudgetSnapshot } from "@/lib/retry-guard";

export const dynamic = "force-dynamic";

function xlm(value: bigint): string {
  return formatUnits(value, 7, 4);
}

export default async function OperatorPage() {
  const requestHeaders = await headers();
  // The proxy already returns 401; this is a second gate if the page is reached directly.
  if (!isOperatorAuthorized(requestHeaders)) notFound();

  const invoices = await listProofReceivedInvoices();
  const guard = await getRetryBudgetSnapshot();
  const sweep = await readBackgroundRetryStatus();
  const lastSweep = sweep.lastSweep;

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
        <section className="panel operator-guard" aria-label="Retry safety">
          <div className="panel-head">
            <span>Retry safety</span>
            <span className="count">{guard.ok ? "ready" : "blocked"}</span>
          </div>
          <div className="operator-guard-body">
            <div className="operator-meta">
              <span>Spend guard</span>
              <span>
                {guard.ok
                  ? `Ready: ${xlm(guard.remainingSpendStroops)} XLM and ${Math.max(0, guard.dailyMaxAttempts - guard.attempts)} attempts left today.`
                  : (guard.message ?? "Retry guard blocked this send.")}
              </span>
              <span>Max fee per retry</span>
              <span>
                {xlm(guard.maxFeeStroops)} XLM (next fee at most{" "}
                {xlm(guard.maxNextFeeStroops)} XLM)
              </span>
              <span>Daily spend</span>
              <span>
                {xlm(guard.spentStroops)} of {xlm(guard.dailySpendStroops)} XLM ·{" "}
                {guard.attempts} of {guard.dailyMaxAttempts} attempts ({guard.day} UTC)
              </span>
              <span>Executor reserve</span>
              <span>
                {xlm(guard.reserveStroops)} XLM
                {guard.address ? ` · ${guard.address}` : " · no executor key"}
              </span>
              <span>Background sweep</span>
              <span>
                {!sweep.enabled
                  ? "Off: BACKGROUND_RETRY=0."
                  : !sweep.configured
                    ? "Off: STELLAR_RETRY_KMS_KEY_ID and STELLAR_RETRY_SECRET are not set."
                    : `On, every ${Math.round(sweep.intervalMs / 1000)} s. Up to ${sweep.maxPerSweep} invoices per sweep, ${sweep.maxAttempts} attempts per invoice, ${Math.round(sweep.windowSeconds / 60)} min window, ${sweep.minSpacingSeconds} s between attempts.`}
              </span>
              <span>Last sweep</span>
              <span>
                {lastSweep
                  ? `${isoTime(lastSweep.at)} · ${
                      lastSweep.ran
                        ? `ran: scanned ${lastSweep.scanned}, ${lastSweep.candidates} candidates, ${lastSweep.attempted} attempted, ${lastSweep.served} served`
                        : `skipped (${lastSweep.skipped ?? "unknown"})`
                    }${lastSweep.message ? ` · ${lastSweep.message}` : ""}`
                  : "No sweep recorded yet."}
              </span>
            </div>
          </div>
        </section>

        <section className="panel" aria-label="Missed-fill test alert">
          <div className="panel-head">
            <span>Missed-fill test alert</span>
            <span className="count">testnet only</span>
          </div>
          <div className="operator-guard-body">
            <div className="operator-meta">
              <span>What it does</span>
              <span>
                Sends one test alert to the configured missed-fill webhook. It does not create or change
                invoices, and it does not change the monitor status.
              </span>
            </div>
            <OperatorTestAlertButton />
          </div>
        </section>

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
