import Link from "next/link";
import { SiteFooter, SiteHeader } from "@/components/SiteHeader";

export default function NotFound() {
  return (
    <>
      <SiteHeader />
      <main className="wrap receipt-page">
        <div className="not-found">
          <h1>Not found.</h1>
          <p className="lead">This page does not exist. Check the link.</p>
          <Link className="btn btn-primary" href="/dashboard">
            Go to dashboard
          </Link>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
