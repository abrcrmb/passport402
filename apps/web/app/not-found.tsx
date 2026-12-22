import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/SiteHeader";

export default function NotFound() {
  return (
    <>
      <SiteHeader />
      <main className="wrap receipt-page">
        <div className="not-found">
          <span className="eyebrow">404</span>
          <h1>Not found.</h1>
          <p className="lead" style={{ marginBottom: 18 }}>
            This page does not exist. Check the link, or run a new paid request.
          </p>
          <Link className="btn btn-primary" href="/dashboard">
            Back to the dashboard →
          </Link>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
