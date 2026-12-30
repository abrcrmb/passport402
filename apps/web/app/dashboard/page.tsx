import { SiteFooter, SiteHeader } from "@/components/SiteHeader";
import DashboardClient from "@/components/DashboardClient";
import { links } from "@/lib/links";

export const dynamic = "force-dynamic";

const ROUTER = "0xaa3921fe3a2e5cda3555d7b3bb9081be855a422a";
const MULTISIG = "0xcbcbbed5d58e5fd10dc4cfccd3a482fc4b9715bc";
const SETTLEMENT = "CDKD4VAEXPCL5SANXKTHTNBTYNC6VTL4CJTQ5XYXF6YRNCDSTBI5XTC4";
const REFUND_INVOICE = "0x71ead16da6b800ffed412ac35657ddfed41302d33fef8fc7c2bf2f034b6cfa9a";
const REFUND_PAY_TX = "0x2c9d0a47bee0aaa382aeb591e83befe9becc6eb71fe1e92757672e8923388db9";
const REFUND_PROPOSE_TX = "0x4bd77bece13f430361465a971235cb213f469cb85b5f381d7c245ca797183163";
const REFUND_CONFIRM_TX = "0x2262cf1dea39b00874a83cfb1104aac12f79a36d5cbc1b98dd0a95f42db7139a";
const REFUND_EXECUTE_TX = "0xdeee751ce98cb24801a9980451c599f58a5ea59deb9b1452ef911db0fce870de";
const X402_WRAPPED_TX = "209d48f8b49d0f07cd14c6b4b2acf0defe53fa1c2e08d38d05103954672bce62";
const X402_CLIENT_TX = "892a5c8e11791e70045ec047fb1650c97b6e88f9c1abbd290b5fdde069caad31";

export default function DashboardPage() {
  return (
    <>
      <SiteHeader cta={false} />
      <div className="page-head">
        <div className="wrap">
          <h1>Run a paid request.</h1>
          <p className="lead">
            No wallet needed. The server demo agent pays 0.25 test USDC on Arbitrum Sepolia and shows the
            receipt after Stellar settles.
          </p>
        </div>
      </div>
      <main className="wrap dash">
        <DashboardClient />

        <section className="panel" aria-label="Refunds, multisig and verification">
          <div className="panel-head">
            <span>Refunds, multisig and verification</span>
            <span className="count">On-chain proofs · testnet only</span>
          </div>
          <div className="verify-body">
            <p className="verify-copy">
              The current router owner is the 2-of-2 <code className="mono">PassportOwnerMultisig</code> (
              <a className="text-link mono" href={links.arbAddress(MULTISIG)} target="_blank" rel="noreferrer">
                {MULTISIG}
              </a>
              , owners <code className="mono">0x30d1…F2b7</code> and <code className="mono">0xb8F9…6cf1</code>). The multisig
              supports owner rotation through confirmed self-calls. The Stellar settlement owner account has two signers
              with medium and high thresholds set to 2. The current EVM router and multisig were deployed on 2026-12-30
              from this source and are not yet source-verified; the settlement WASM has a StellarExpert validation record.
            </p>
            <div className="receipt-links">
              <a className="btn btn-sm" href={links.arbAddress(ROUTER)} target="_blank" rel="noreferrer">
                Arbiscan: PassportRouter
              </a>
              <a className="btn btn-sm" href={links.arbAddress(MULTISIG)} target="_blank" rel="noreferrer">
                Arbiscan: PassportOwnerMultisig
              </a>
              <a className="btn btn-sm" href={links.stellarContract(SETTLEMENT)} target="_blank" rel="noreferrer">
                StellarExpert: settlement
              </a>
              <a className="btn btn-sm" href={links.githubBlob("docs/security.md")} target="_blank" rel="noreferrer">
                Security and trust model
              </a>
            </div>

            <div className="kv-list">
              <div className="kv">
                <span className="k">Refund proof (owner-only, 2-of-2 multisig)</span>
                <span className="v">
                  On the previous v2 router (now drained), an undeliverable 0.25 USDC payment (invoice{" "}
                  <code className="mono">0x71ead16d…6cfa9a</code>, invalid seller string) was refunded on 2026-12-27.
                  Proposal 1:{" "}
                  <a className="text-link" href={links.arbTx(REFUND_PROPOSE_TX)} target="_blank" rel="noreferrer">
                    propose
                  </a>{" "}
                  ·{" "}
                  <a className="text-link" href={links.arbTx(REFUND_CONFIRM_TX)} target="_blank" rel="noreferrer">
                    confirm
                  </a>{" "}
                  ·{" "}
                  <a className="text-link" href={links.arbTx(REFUND_EXECUTE_TX)} target="_blank" rel="noreferrer">
                    execute
                  </a>
                  . After execution, <code className="mono">payments(invoice).refunded = true</code> and the 0.25 USDC
                  went back to the payer.
                </span>
              </div>
              <div className="kv">
                <span className="k">Refunded payment</span>
                <span className="v">
                  <a className="text-link mono" href={links.arbTx(REFUND_PAY_TX)} target="_blank" rel="noreferrer">
                    payment tx
                  </a>{" "}
                  ·{" "}
                  <a className="text-link" href={links.lzScan(REFUND_PAY_TX)} target="_blank" rel="noreferrer">
                    LayerZero Scan (FAILED / SIMULATION_REVERTED)
                  </a>{" "}
                  ·{" "}
                  <a className="text-link" href={`/verify?invoice=${encodeURIComponent(REFUND_INVOICE)}`}>
                    verify on Stellar (not paid)
                  </a>{" "}
                  ·{" "}
                  <a className="text-link" href={links.githubBlob("docs/evidence.md")} target="_blank" rel="noreferrer">
                    evidence
                  </a>
                </span>
              </div>
              <div className="kv">
                <span className="k">Standard x402 Stellar exact</span>
                <span className="v">
                  Official <code className="mono">@x402/fetch</code> + <code className="mono">@x402/stellar</code>{" "}
                  clients paid the live seller directly on Stellar (no Arbitrum tx):{" "}
                  <a className="text-link" href={links.stellarTx(X402_WRAPPED_TX)} target="_blank" rel="noreferrer">
                    wrapFetchWithPayment tx
                  </a>{" "}
                  ·{" "}
                  <a className="text-link" href={links.stellarTx(X402_CLIENT_TX)} target="_blank" rel="noreferrer">
                    x402HTTPClient tx
                  </a>{" "}
                  ·{" "}
                  <a
                    className="text-link"
                    href={links.githubBlob("docs/x402-live-proof.json")}
                    target="_blank"
                    rel="noreferrer"
                  >
                    challenge, PAYMENT-SIGNATURE header and PAYMENT-RESPONSE
                  </a>
                </span>
              </div>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
