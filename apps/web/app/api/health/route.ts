import { getHealth } from "@/lib/chain";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  try {
    const health = await getHealth();
    return Response.json(health, {
      status: health.ok ? 200 : 503,
      headers: { "cache-control": "no-store" },
    });
  } catch (error) {
    return Response.json(
      { ok: false, errors: [error instanceof Error ? error.message : String(error)] },
      { status: 503 },
    );
  }
}
