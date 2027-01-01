import { receiptPublicKeyFromSecret } from "@passport402/sdk/receipt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Published receipt verification key. Public data only; never returns the secret. */
export async function GET(): Promise<Response> {
  const signingKey = process.env.RECEIPT_SIGNING_KEY?.trim();
  if (!signingKey) {
    return Response.json(
      { error: "Receipt signing is not configured on this deployment." },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
  try {
    const key = receiptPublicKeyFromSecret(signingKey);
    return Response.json(
      { schemaVersion: "passport402.receipt.v1", ...key },
      { headers: { "cache-control": "public, max-age=300" } },
    );
  } catch {
    return Response.json(
      { error: "Receipt signing key is invalid." },
      { status: 500, headers: { "cache-control": "no-store" } },
    );
  }
}
