import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/SiteHeader";
import { deployment } from "@/lib/deployment";
import { links } from "@/lib/links";

const GATE_TX = "0xa02d8d199e5a16ca4abf75291d6ace8f38bb0b61b5cb089b1dc4e2ec52a19032";

const FAQ = [
  {
    q: "Is this mainnet?",
    a: "No. Passport 402 runs on Arbitrum Sepolia and Stellar testnet with test USDC only. Do not send real funds.",
  },
  {
    q: "What does the seller trust?",
    a: "Only PassportSettlement.is_paid(invoiceId) and get_payment(invoiceId) on Stellar. The payment proof in the request header is a hint. The seller reads Stellar before it serves data.",
  },
  {
    q: "Does the agent need a Stellar wallet?",
    a: "No. The agent holds USDC on Arbitrum and calls PassportRouter.pay(). PassportSettlement pays the seller on Stellar from its USDC vault.",
  },
  {
    q: "Who pays the LayerZero fee?",
    a: "The router pays the LayerZero fee from its ETH float on Arbitrum. The operator funds the float and the Stellar USDC vault. The owner can pause the contracts and change config.",
  },
  {
    q: "How long does a paid call take?",
    a: "About 25 to 35 seconds on testnet. The API returns 202 with Retry-After while settlement is pending. The client polls, then gets 200 after Stellar settles.",
  },
  {
    q: "Is stock x402 supported?",
    a: "No. Passport uses a custom passport scheme with custom headers and a fixed message layout. It is not stock x402 and it does not claim that any x402 API works unchanged.",
  },
];

export default function LandingPage() {
  const router = deployment.arbitrumSepolia.router;
  const settlement = deployment.stellar.settlement;

  return (
    <>
      <SiteHeader />
      <div className="ticker" aria-hidden="true">
        <div className="ticker-track">
          <span>
            <em>Testnet only</em> — Arbitrum Sepolia → Stellar testnet · Test USDC
          </span>
          <span>
            <em>Testnet only</em> — Arbitrum Sepolia → Stellar testnet · Test USDC
          </span>
          <span>
            <em>Testnet only</em> — Arbitrum Sepolia → Stellar testnet · Test USDC
          </span>
        </div>
      </div>

      <main>
        <section className="hero">
          <div className="wrap hero-grid">
            <div>
              <span className="eyebrow">Arbitrum Sepolia → Stellar testnet</span>
              <h1>
                Give your <span className="hl">agent</span> a passport.
              </h1>
              <p className="lead">
                Your AI agent pays USDC on Arbitrum. A Stellar API checks the payment on-chain and answers.
                One HTTP 402. No Stellar wallet for the agent. No bridge to trust.
              </p>
              <div className="hero-actions">
                <Link className="btn btn-primary" href="/dashboard">
                  Open the app →
                </Link>
                <a className="btn" href="#how-it-works">
                  See how it works
                </a>
                <a className="btn" href={links.demoVideo} target="_blank" rel="noreferrer">
                  Watch the 90 s demo ↗
                </a>
              </div>
              <div className="hero-meta">
                <span className="pill pill-blue">0.25 test USDC per call</span>
                <span className="pill pill-lime">Stellar settles in ~30 s</span>
                <span className="pill">Testnet only</span>
              </div>
            </div>

            <div className="ticket" aria-label="How one paid call moves">
              <div className="ticket-head">
                <span>One paid call</span>
                <span className="code">P402</span>
              </div>
              <div className="ticket-row">
                <span className="n">01</span>
                <strong>API says 402 + invoice</strong>
                <span className="val">0.25 USDC</span>
              </div>
              <div className="ticket-row">
                <span className="n">02</span>
                <strong>Agent pays on Arbitrum</strong>
                <span className="val">pay()</span>
              </div>
              <div className="ticket-row">
                <span className="n">03</span>
                <strong>LayerZero moves the proof</strong>
                <span className="val">1 message</span>
              </div>
              <div className="ticket-row">
                <span className="n">04</span>
                <strong>Stellar vault pays seller</strong>
                <span className="val">is_paid</span>
              </div>
              <div className="ticket-row">
                <span className="n">05</span>
                <strong>API returns the data</strong>
                <span className="val">200 OK</span>
              </div>
              <div className="ticket-foot">
                <div className="barcode" aria-hidden="true">
                  {Array.from({ length: 34 }).map((_, i) => (
                    <i key={i} />
                  ))}
                </div>
                <span className="mono" style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.06em" }}>
                  TESTNET · NON-TRANSFERABLE
                </span>
              </div>
              <div className="stamp" aria-hidden="true">
                Paid
                <small>Test USDC</small>
              </div>
            </div>
          </div>
        </section>

        <section className="section" id="how-it-works">
          <div className="wrap">
            <div className="section-head">
              <span className="eyebrow">How it works</span>
              <h2>One call, four moves.</h2>
              <p>
                The seller keeps its API on Stellar. The agent keeps its USDC on Arbitrum. Passport 402 carries
                the payment between them and leaves a receipt on both chains.
              </p>
            </div>
            <div className="steps">
              <article className="step">
                <span className="step-num">Step 01</span>
                <h3>Challenge</h3>
                <p>
                  The API answers with HTTP 402. The body names the invoice, the seller address, and the price
                  in test USDC.
                </p>
              </article>
              <article className="step">
                <span className="step-num">Step 02</span>
                <h3>Pay on Arbitrum</h3>
                <p>
                  The agent calls PassportRouter.pay(). The router pulls USDC, marks the invoice used, and sends
                  one LayerZero message.
                </p>
              </article>
              <article className="step">
                <span className="step-num">Step 03</span>
                <h3>Settle on Stellar</h3>
                <p>
                  PassportSettlement checks the peer, decodes the message, pays the seller from its USDC vault,
                  and records the invoice.
                </p>
              </article>
              <article className="step">
                <span className="step-num">Step 04</span>
                <h3>Serve</h3>
                <p>
                  The API reads is_paid(invoiceId) on Stellar. It returns 202 while pending. It serves the data
                  only after the payment is true.
                </p>
              </article>
            </div>
            <div className="flow-strip" aria-label="Payment flow">
              <span>CLIENT</span>
              <span className="arrow">→</span>
              <b>402 invoice</b>
              <span className="arrow">→</span>
              <b>pay() on Arbitrum</b>
              <span className="arrow">→</span>
              <b>LayerZero</b>
              <span className="arrow">→</span>
              <b>settle on Stellar</b>
              <span className="arrow">→</span>
              <b>200 OK</b>
            </div>
          </div>
        </section>

        <section className="section proof" id="proof">
          <div className="wrap">
            <div className="section-head">
              <span className="eyebrow">Live on testnet</span>
              <h2>Real payment, real settlement.</h2>
              <p>
                The contracts are deployed. A 0.25 test USDC payment on Arbitrum Sepolia settled to USDC at the
                seller on Stellar testnet. Follow the links to check both chains.
              </p>
            </div>
            <div className="proof-grid">
              <article className="proof-card">
                <span className="proof-label">Arbitrum Sepolia · Router</span>
                <h3>PassportRouter</h3>
                <code className="addr">{router}</code>
                <div className="proof-links">
                  <a className="text-link" href={links.arbAddress(router)} target="_blank" rel="noreferrer">
                    Arbiscan ↗
                  </a>
                  <a className="text-link" href={links.arbTx(GATE_TX)} target="_blank" rel="noreferrer">
                    Gate payment tx ↗
                  </a>
                </div>
              </article>
              <article className="proof-card blue">
                <span className="proof-label">Stellar testnet · Settlement</span>
                <h3>PassportSettlement</h3>
                <code className="addr">{settlement}</code>
                <div className="proof-links">
                  <a className="text-link" href={links.stellarContract(settlement)} target="_blank" rel="noreferrer">
                    Stellar Expert ↗
                  </a>
                  <a className="text-link" href={links.lzScan(GATE_TX)} target="_blank" rel="noreferrer">
                    LayerZero Scan ↗
                  </a>
                </div>
              </article>
            </div>
          </div>
        </section>

        <section className="section">
          <div className="wrap">
            <div className="section-head">
              <span className="eyebrow">Read this first</span>
              <h2>Plain rules.</h2>
            </div>
            <div className="trust-grid">
              <article className="trust-item">
                <span className="tag">Testnet</span>
                <h3>Test USDC only</h3>
                <p>
                  Arbitrum Sepolia and Stellar testnet. The contracts are not audited and not ready for mainnet.{" "}
                  <a className="text-link" href={links.securityNote} target="_blank" rel="noreferrer">
                    Security note ↗
                  </a>
                </p>
              </article>
              <article className="trust-item">
                <span className="tag">Operator funded</span>
                <h3>Vault and ETH float</h3>
                <p>
                  The operator funds the Stellar USDC vault and the Arbitrum ETH float that pays LayerZero fees.
                </p>
              </article>
              <article className="trust-item">
                <span className="tag">Owner powers</span>
                <h3>Pause and config</h3>
                <p>
                  The owner can pause the contracts, change the peer, and set the price. The seller reads
                  settlement on-chain, not the client header.
                </p>
              </article>
            </div>
          </div>
        </section>

        <section className="section" id="faq">
          <div className="wrap">
            <div className="section-head">
              <span className="eyebrow">FAQ</span>
              <h2>Questions, answered.</h2>
            </div>
            <div className="faq-list">
              {FAQ.map((item) => (
                <details className="faq-item" key={item.q}>
                  <summary>{item.q}</summary>
                  <div className="faq-body">{item.a}</div>
                </details>
              ))}
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </>
  );
}
