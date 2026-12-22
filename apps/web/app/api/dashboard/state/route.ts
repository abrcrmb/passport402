import { getDashboardState } from "@/lib/chain";
import { hostedDemoEnabled, publicUrl } from "@/lib/env";
import { trustedHostnameOf } from "@/lib/demo-controls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const hostHeader = request.headers.get("host") || url.host;
    const state = await getDashboardState({
      hostname: trustedHostnameOf(publicUrl(), hostHeader),
      hostedDemo: hostedDemoEnabled(),
    });
    return Response.json(state, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }
}
