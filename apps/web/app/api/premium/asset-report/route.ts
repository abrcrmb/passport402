import { withPassport } from "@passport402/sdk/seller";
import { createStellarReaderFromDeployment } from "@passport402/sdk/stellar";
import { getInvoiceDb } from "@/lib/db";
import { getDeployment } from "@/lib/chain";
import { getAssetReport } from "@/lib/horizon";
import { publicUrl } from "@/lib/env";
import { getX402FacilitatorPool } from "@/lib/x402";
import { maintenanceGuard } from "@/lib/maintenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const deployment = getDeployment();
const chain = createStellarReaderFromDeployment(deployment, deployment.stellar.seller);

const handler = withPassport(
  async (request) => {
    const asset = new URL(request.url).searchParams.get("asset");
    return { status: 200, body: await getAssetReport(asset) };
  },
  {
    price: "0.25",
    stellarAddress: deployment.stellar.seller,
    resource: "/api/premium/asset-report",
    description: "Stellar testnet asset report: issuer flags, trustline sample, last payment",
    mimeType: "application/json",
    deployment,
    store: getInvoiceDb(),
    chain,
    publicUrl: publicUrl() || undefined,
    x402FacilitatorPool: getX402FacilitatorPool(),
  },
);

export async function GET(request: Request): Promise<Response> {
  const maintenance = maintenanceGuard();
  if (maintenance) return maintenance;
  return handler(request);
}
