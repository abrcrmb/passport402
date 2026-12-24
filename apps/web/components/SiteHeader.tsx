import Link from "next/link";

export function SiteHeader() {
  return (
    <header className="site-header">
      <div className="wrap bar">
        <Link href="/" className="brand" aria-label="Passport 402 home">
          <span className="brand-mark">Passport 402</span>
          <span className="brand-tag">Testnet</span>
        </Link>
        <nav className="site-nav" aria-label="Main">
          <a className="nav-link optional" href="/#how-it-works">
            How it works
          </a>
          <a className="nav-link optional" href="/#proof">
            Proof
          </a>
          <a className="nav-link optional" href="/#faq">
            FAQ
          </a>
          <Link className="btn btn-primary btn-sm" href="/dashboard">
            Open the app →
          </Link>
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="wrap footer-row">
        <span>Passport 402 — Stellar Hacks: Full Orbit 2026</span>
        <span>
          <a className="text-link" href="https://github.com/abrcrmb/passport402" target="_blank" rel="noreferrer">
            GitHub ↗
          </a>{" "}
          ·{" "}
          <a
            className="text-link"
            href="https://github.com/abrcrmb/passport402/blob/main/docs/demo.mp4"
            target="_blank"
            rel="noreferrer"
          >
            Demo video ↗
          </a>{" "}
          ·{" "}
          <a
            className="text-link"
            href="https://github.com/abrcrmb/passport402/blob/main/docs/security.md"
            target="_blank"
            rel="noreferrer"
          >
            Security note ↗
          </a>{" "}
          · Testnet only
        </span>
      </div>
    </footer>
  );
}
