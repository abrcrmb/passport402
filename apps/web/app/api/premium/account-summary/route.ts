import { withPassport } from "@passport402/sdk/seller";
import { createStellarReaderFromDeployment } from "@passport402/sdk/stellar";
import { getInvoiceDb } from "@/lib/db";
import { getDeployment } from "@/lib/chain";
import { getAccountSummary } from "@/lib/horizon";
import { publicUrl } from "@/lib/env";
import { getX402FacilitatorPool } from "@/lib/x402";
import { maintenanceGuard } from "@/lib/maintenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const deployment = getDeployment();
const chain = createStellarReaderFromDeployment(deployment, deployment.stellar.seller);

const handler = withPassport(
  async (request) => {
    const account = new URL(request.url).searchParams.get("account");
    return { status: 200, body: await getAccountSummary(account) };
  },
  {
    price: "0.25",
    stellarAddress: deployment.stellar.seller,
    resource: "/api/premium/account-summary",
    description: "Stellar testnet account summary: sequence, flags, balances, signers",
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
