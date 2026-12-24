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

const MOVES = [
  {
    n: "01",
    title: "Challenge",
    body: "The API answers with HTTP 402. The body names the invoice, the seller address, and the price in test USDC.",
  },
  {
    n: "02",
    title: "Pay on Arbitrum",
    body: "The agent calls PassportRouter.pay(). The router pulls USDC, marks the invoice used, and sends one LayerZero message.",
  },
  {
    n: "03",
    title: "Settle on Stellar",
    body: "PassportSettlement checks the peer, decodes the message, pays the seller from its USDC vault, and records the invoice.",
  },
  {
    n: "04",
    title: "Serve",
    body: "The API reads is_paid(invoiceId) on Stellar. It returns 202 while pending. It serves the data only after the payment is true.",
  },
];

const RAIL = [
  { tag: "Client", title: "402 invoice", body: "Price, seller and a fresh invoice ID." },
  { tag: "Arbitrum Sepolia", title: "pay()", body: "USDC moves into the router. The invoice is marked used." },
  { tag: "LayerZero", title: "One message", body: "The router sends the fixed payment proof to Stellar.", active: true },
  { tag: "Stellar testnet", title: "is_paid", body: "The vault pays the seller and records the receipt." },
  { tag: "Client", title: "200 OK", body: "The API serves the report after the check passes." },
];

export default function LandingPage() {
  const router = deployment.arbitrumSepolia.router;
  const settlement = deployment.stellar.settlement;

  return (
    <>
      <SiteHeader />
      <main>
        <section className="hero-sky">
          <div className="hero-backdrop" aria-hidden="true">
            <div className="hero-glow" />
          </div>
          <div className="wrap hero hero-grid">
            <div className="hero-copy">
              <span className="hero-badge">
                <i aria-hidden="true" />
                Testnet live · Arbitrum Sepolia → Stellar testnet
              </span>
              <h1>
                A passport
                <span>for your agent.</span>
              </h1>
              <p className="hero-lead">
                Your AI agent pays 0.25 test USDC on Arbitrum. A Stellar API checks the payment on-chain and
                answers. No Stellar wallet for the agent.
              </p>
              <div className="hero-actions">
                <Link className="btn btn-primary btn-lg" href="/dashboard">
                  Open the app →
                </Link>
                <a className="btn btn-lg btn-on-sky" href="#how-it-works">
                  See how it works
                </a>
              </div>
            </div>

            <div className="passport-wrap">
              <div className="passport-card" aria-label="One paid call on Passport 402">
                <div className="passport-cover">
                  <div className="passport-cover-top">
                    <span>Passport 402 · Testnet</span>
                    <b>Live</b>
                  </div>
                  <div className="passport-amount">
                    <strong>0.25</strong>
                    <span>test USDC</span>
                  </div>
                  <div className="passport-route">
                    <b>Arbitrum</b>
                    <i aria-hidden="true" />
                    <span>LayerZero</span>
                    <i aria-hidden="true" />
                    <b>Stellar</b>
                  </div>
                </div>
                <div className="passport-sheet">
                  <div className="passport-rows">
                    <div className="passport-row">
                      <span>Resource</span>
                      <b>asset-report</b>
                    </div>
                    <div className="passport-row">
                      <span>Settlement</span>
                      <b>is_paid → true</b>
                    </div>
                    <div className="passport-row">
                      <span>Answer</span>
                      <b>200 OK</b>
                    </div>
                    <div className="passport-bars" aria-hidden="true">
                      {Array.from({ length: 38 }).map((_, i) => (
                        <i key={i} />
                      ))}
                    </div>
                  </div>
                  <div className="passport-stamp">
                    Paid
                    <small>Test USDC</small>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="hero-after">
          <div className="wrap" data-reveal>
            <p>
              No wallet popup. No bridge to trust. One click runs the whole path and shows the receipt on both
              chains.
            </p>
            <div className="hero-actions">
              <Link className="btn btn-primary" href="/dashboard">
                Run a paid request →
              </Link>
              <a className="btn" href={links.demoVideo} target="_blank" rel="noreferrer">
                Watch the 90 s demo ↗
              </a>
            </div>
          </div>
        </section>

        <section className="section" id="how-it-works">
          <div className="wrap">
            <div className="section-head" data-reveal>
              <h2>One call, four moves.</h2>
              <p>
                The seller keeps its API on Stellar. The agent keeps its USDC on Arbitrum. Passport 402 carries
                the payment between them and leaves a receipt on both chains.
              </p>
            </div>
            <div className="steps">
              {MOVES.map((move) => (
                <article className="step" key={move.n} data-reveal>
                  <span className="step-num">{move.n}</span>
                  <h3>{move.title}</h3>
                  <p>{move.body}</p>
                </article>
              ))}
            </div>
          </div>
        </section>

        <section className="section-tight" aria-label="Payment rail">
          <div className="wrap">
            <div className="rail-panel" data-reveal>
              <div className="section-head">
                <h2>The whole route, on one rail.</h2>
                <p>
                  Each paid call leaves the same small trail. You can open any step on Arbiscan, LayerZero Scan,
                  or Stellar Expert.
                </p>
              </div>
              <div className="rail-track">
                <span className="rail-beacon" aria-hidden="true" />
                {RAIL.map((stop, index) => (
                  <div className="rail-step" key={stop.title}>
                    <div className={`rail-stop${stop.active ? " active" : ""}`}>
                      <span className="tag">{stop.tag}</span>
                      <h3>{stop.title}</h3>
                      <p>{stop.body}</p>
                    </div>
                    {index < RAIL.length - 1 ? (
                      <span className="rail-link" aria-hidden="true">
                        →
                      </span>
                    ) : null}
                  </div>
                ))}
              </div>
              <div className="rail-foot">
                <span>Fixed message: version 1 · 62 + seller_len bytes · 0.25 test USDC per call</span>
                <Link className="btn btn-primary btn-sm" href="/dashboard">
                  Try the rail →
                </Link>
              </div>
            </div>
          </div>
        </section>

        <section className="section" id="proof">
          <div className="wrap">
            <div className="sky-band">
              <div className="section-head" data-reveal>
                <span className="eyebrow">Live on testnet</span>
                <h2>Real payment, real settlement.</h2>
                <p>
                  The contracts are deployed. A 0.25 test USDC payment on Arbitrum Sepolia settled to USDC at
                  the seller on Stellar testnet. Follow the links to check both chains.
                </p>
              </div>
              <div className="proof-grid">
                <article className="proof-card" data-reveal>
                  <span className="proof-label">Arbitrum Sepolia · Router</span>
                  <h3>PassportRouter</h3>
                  <code className="addr">{router}</code>
                  <div className="proof-links">
                    <a className="btn btn-sm" href={links.arbAddress(router)} target="_blank" rel="noreferrer">
                      Arbiscan ↗
                    </a>
                    <a className="btn btn-sm" href={links.arbTx(GATE_TX)} target="_blank" rel="noreferrer">
                      Gate payment tx ↗
                    </a>
                  </div>
                </article>
                <article className="proof-card" data-reveal>
                  <span className="proof-label">Stellar testnet · Settlement</span>
                  <h3>PassportSettlement</h3>
                  <code className="addr">{settlement}</code>
                  <div className="proof-links">
                    <a className="btn btn-sm" href={links.stellarContract(settlement)} target="_blank" rel="noreferrer">
                      Stellar Expert ↗
                    </a>
                    <a className="btn btn-sm" href={links.lzScan(GATE_TX)} target="_blank" rel="noreferrer">
                      LayerZero Scan ↗
                    </a>
                  </div>
                </article>
              </div>
            </div>
          </div>
        </section>

        <section className="section">
          <div className="wrap">
            <div className="section-head" data-reveal>
              <span className="eyebrow">Read this first</span>
              <h2>Plain rules.</h2>
              <p>
                Short and honest. These limits are part of the design, not fine print.
              </p>
            </div>
            <div className="rules">
              <article className="trust-item" data-reveal>
                <span className="tag">Testnet</span>
                <h3>Test USDC only</h3>
                <p>
                  Arbitrum Sepolia and Stellar testnet. The contracts are not audited and not ready for mainnet.{" "}
                  <a className="text-link" href={links.securityNote} target="_blank" rel="noreferrer">
                    Security note ↗
                  </a>
                </p>
              </article>
              <article className="trust-item" data-reveal>
                <span className="tag">Operator funded</span>
                <h3>Vault and ETH float</h3>
                <p>
                  The operator funds the Stellar USDC vault and the Arbitrum ETH float that pays LayerZero fees.
                </p>
              </article>
              <article className="trust-item" data-reveal>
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
            <div className="section-head left" data-reveal>
              <h2>Questions</h2>
            </div>
            <div className="faq-list">
              {FAQ.map((item) => (
                <details className="faq-item" key={item.q} data-reveal>
                  <summary>{item.q}</summary>
                  <div className="faq-body">{item.a}</div>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="cta-wrap">
          <div className="wrap">
            <div className="cta-band" data-reveal>
              <h2>Send your agent with a passport.</h2>
              <p>One button runs a real testnet payment and shows the receipt from both chains.</p>
              <Link className="btn btn-primary btn-lg" href="/dashboard">
                Run a paid request →
              </Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
