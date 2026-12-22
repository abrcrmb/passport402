import Link from "next/link";
import { notFound } from "next/navigation";
import { SiteFooter, SiteHeader } from "@/components/SiteHeader";
import { getInvoiceDb } from "@/lib/db";
import { isoTime, shortHex } from "@/lib/format";
import { links } from "@/lib/links";
import { backfillStellarTx, buildReceipt } from "@/lib/receipt";

export const dynamic = "force-dynamic";

export default async function ReceiptPage({ params }: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = await params;
  const invoice = getInvoiceDb().getInvoice(invoiceId.toLowerCase());

  if (!invoice) notFound();

  const receipt = buildReceipt(await backfillStellarTx(invoice));
  const amount = `${(Number(receipt.amount6) / 1_000_000).toFixed(2)} USDC`;

  return (
    <>
      <SiteHeader />
      <main className="wrap receipt-page">
        <div className="receipt-wrap">
          <article className="receipt-ticket">
            <div className="ticket-head">
              <span>Passport 402 · Testnet</span>
              <span className="code">{shortHex(receipt.invoiceId, 8, 6)}</span>
            </div>
            <div className="receipt-body">
              <div className="receipt-status-row">
                <span className="big-status">{receipt.status === "served" ? "Paid & served" : receipt.status.replace("_", " ")}</span>
                <span className={`status-badge ${receipt.status}`}>{receipt.status.replace("_", " ")}</span>
              </div>

              <div className="kv-list">
                <div className="kv">
                  <span className="k">Invoice ID</span>
                  <span className="v">{receipt.invoiceId}</span>
                </div>
                <div className="kv">
                  <span className="k">Resource</span>
                  <span className="v">{receipt.resource}</span>
                </div>
                <div className="kv">
                  <span className="k">Amount</span>
                  <span className="v">
                    {amount} (price6 {receipt.amount6} · price7 {receipt.amount7})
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
                <div className="kv">
                  <span className="k">Arbitrum tx</span>
                  <span className="v">{receipt.baseTx ?? "No data"}</span>
                </div>
                <div className="kv">
                  <span className="k">LayerZero GUID</span>
                  <span className="v">{receipt.lzGuid ?? "No data"}</span>
                </div>
                <div className="kv">
                  <span className="k">Stellar tx</span>
                  <span className="v">{receipt.stellarTx ?? "No data (settled, read from contract state)"}</span>
                </div>
              </div>

              <div className="receipt-links">
                {receipt.links.base ? (
                  <a className="btn btn-sm" href={receipt.links.base} target="_blank" rel="noreferrer">
                    Arbiscan ↗
                  </a>
                ) : null}
                {receipt.links.lzScan ? (
                  <a className="btn btn-sm" href={receipt.links.lzScan} target="_blank" rel="noreferrer">
                    LayerZero Scan ↗
                  </a>
                ) : null}
                {receipt.links.stellar ? (
                  <a className="btn btn-sm" href={receipt.links.stellar} target="_blank" rel="noreferrer">
                    Stellar Expert ↗
                  </a>
                ) : null}
                <a className="btn btn-sm btn-lime" href={links.receiptApi(receipt.invoiceId)}>
                  Receipt JSON ↗
                </a>
              </div>

              {receipt.payload ? (
                <>
                  <span className="eyebrow" style={{ marginTop: 24, display: "inline-flex" }}>
                    Served payload
                  </span>
                  <pre className="receipt-payload">{JSON.stringify(receipt.payload, null, 2)}</pre>
                </>
              ) : null}
            </div>
          </article>

          <div style={{ display: "flex", gap: 12, marginTop: 26, flexWrap: "wrap" }}>
            <Link className="btn" href="/dashboard">
              ← Back to dashboard
            </Link>
            <Link className="btn" href="/">
              Home
            </Link>
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
