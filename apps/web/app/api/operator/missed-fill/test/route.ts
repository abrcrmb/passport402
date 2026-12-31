import { isOperatorAuthorized, operatorAuthFailureResponse } from "@/lib/operator-auth";
import { publicUrl } from "@/lib/env";
import { isAllowedOrigin, requestOriginOf } from "@/lib/demo-controls";
import { getDeployment } from "@/lib/chain";
import { sendMissedFillTestAlert } from "@/lib/missed-fill-monitor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Send one missed-fill test alert from the deployed service. Operator auth
 * only. It never touches the invoice database, so no test invoices are made.
 * It is enabled only on the testnet deployment.
 */
export async function POST(request: Request): Promise<Response> {
  if (!isOperatorAuthorized(request.headers)) return operatorAuthFailureResponse();

  const deployment = getDeployment();
  if (deployment.network !== "testnet" || deployment.arbitrumSepolia.chainId !== 421614) {
    return Response.json(
      { ok: false, error: "The missed-fill test alert is allowed on testnet only." },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }

  const headers = request.headers;
  const configuredPublicUrl = publicUrl();
  const requestOrigin = configuredPublicUrl || requestOriginOf(headers, request.url);
  if (!isAllowedOrigin(headers.get("origin"), requestOrigin, configuredPublicUrl, false)) {
    return Response.json(
      { ok: false, error: "Cross-origin requests are not allowed." },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }

  const result = await sendMissedFillTestAlert();
  const ok = result.ran && result.message === null;
  return Response.json(
    {
      ok,
      sent: ok,
      event: result.event,
      skipped: result.skipped ?? null,
      message: result.message,
    },
    { status: ok ? 200 : result.skipped === "disabled" ? 503 : 502, headers: { "cache-control": "no-store" } },
  );
}
