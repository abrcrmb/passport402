import Link from "next/link";
import { links } from "@/lib/links";

export function SiteHeader({ cta = true }: { cta?: boolean }) {
  return (
    <header className="site-header">
      <div className="bar">
        <Link href="/" className="brand" aria-label="Passport 402 home">
          <span className="brand-mark">Passport 402</span>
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
          <Link className="nav-link optional" href="/verify">
            Verify payment
          </Link>
          {cta ? (
            <Link className="btn btn-primary" href="/dashboard">
              Run a paid request
            </Link>
          ) : null}
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="wrap footer-row">
        <span>Passport 402. Testnet only. Stellar Hacks: Full Orbit 2026.</span>
        <span className="footer-links">
          <a className="text-link" href={links.repo} target="_blank" rel="noreferrer">
            GitHub
          </a>
          <a className="text-link" href={links.demoVideo} target="_blank" rel="noreferrer">
            Demo video
          </a>
          <Link className="text-link" href="/verify">
            Verify payment
          </Link>
          <a className="text-link" href={links.securityNote} target="_blank" rel="noreferrer">
            Security note
          </a>
        </span>
      </div>
    </footer>
  );
}
