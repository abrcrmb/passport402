import { getInvoiceDb } from "@/lib/db";
import { buildReceipt, prepareReceipt } from "@/lib/receipt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ invoiceId: string }> },
): Promise<Response> {
  const { invoiceId } = await params;
  const invoice = await getInvoiceDb().getInvoice(invoiceId.toLowerCase());
  if (!invoice) {
    return Response.json({ error: "Receipt not found." }, { status: 404 });
  }
  const receipt = buildReceipt(await prepareReceipt(invoice));
  return Response.json(receipt, {
    headers: { "cache-control": "no-store" },
  });
}
