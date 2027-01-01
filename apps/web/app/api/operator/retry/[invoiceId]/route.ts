import { isOperatorAuthorized, operatorAuthFailureResponse } from "@/lib/operator-auth";
import { publicUrl } from "@/lib/env";
import { isAllowedOrigin, requestOriginOf } from "@/lib/demo-controls";
import { retryInvoiceDelivery } from "@/lib/retry-delivery";
import { maintenanceGuard } from "@/lib/maintenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const INVOICE_ID = /^0x[0-9a-f]{64}$/;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ invoiceId: string }> },
): Promise<Response> {
  if (!isOperatorAuthorized(request.headers)) return operatorAuthFailureResponse();
  const maintenance = maintenanceGuard();
  if (maintenance) return maintenance;

  const headers = request.headers;
  const configuredPublicUrl = publicUrl();
  const requestOrigin = configuredPublicUrl || requestOriginOf(headers, request.url);
  if (!isAllowedOrigin(headers.get("origin"), requestOrigin, configuredPublicUrl, false)) {
    return Response.json({ ok: false, error: "Cross-origin requests are not allowed." }, { status: 403 });
  }

  const { invoiceId } = await params;
  const id = invoiceId.toLowerCase();
  if (!INVOICE_ID.test(id)) {
    return Response.json(
      { ok: false, error: "Invalid invoice id." },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  const result = await retryInvoiceDelivery({
    invoiceId: id,
    baseUrl: configuredPublicUrl || requestOrigin,
    source: "operator",
  });
  return Response.json(
    {
      ok: result.ok,
      delivered: result.delivered,
      served: result.served,
      alreadyDelivered: result.alreadyDelivered,
      reason: result.reason,
      message: result.message,
      invoiceId: result.invoiceId ?? id,
      status: result.served ? "served" : result.reason,
      ...(result.stellarTx ? { stellarTx: result.stellarTx } : {}),
    },
    { status: 200, headers: { "cache-control": "no-store" } },
  );
}
