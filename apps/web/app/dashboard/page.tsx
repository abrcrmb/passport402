import { SiteFooter, SiteHeader } from "@/components/SiteHeader";
import DashboardClient from "@/components/DashboardClient";

export const dynamic = "force-dynamic";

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
      </main>
      <SiteFooter />
    </>
  );
}
