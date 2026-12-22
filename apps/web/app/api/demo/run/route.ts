import {
  getDeployment,
  getDemoAgent,
  getDemoProcessState,
  setDemoRunning,
  getHealth,
} from "@/lib/chain";
import { runDemoCall } from "@/lib/demo-agent";
import { getInvoiceDb } from "@/lib/db";
import {
  clientIpOf,
  dayStartUtc,
  evaluateDemoGate,
  ipHashOf,
  isAllowedOrigin,
  requestOriginOf,
  trustedHostnameOf,
} from "@/lib/demo-controls";
import { demoDailyRuns, demoIpDailyRuns, hostedDemoEnabled, publicUrl } from "@/lib/env";
import { unixNow } from "@/lib/format";
import { links } from "@/lib/links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

function blocked(result: Exclude<Awaited<ReturnType<typeof evaluateDemoGate>>, { ok: true }>): Response {
  const headers: Record<string, string> = { "cache-control": "no-store" };
  if (result.retryAfter) headers["Retry-After"] = String(result.retryAfter);
  return Response.json(
    {
      ok: false,
      error: result.error,
      reason: result.reason,
      ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}),
    },
    { status: result.status, headers },
  );
}

export async function POST(request: Request): Promise<Response> {
  const headers = request.headers;
  const hostedDemo = hostedDemoEnabled();
  const configuredPublicUrl = publicUrl();
  // When PUBLIC_URL is set it is the only trusted origin and host name. A
  // client-supplied Host header cannot make a public host look local.
  const requestOrigin = configuredPublicUrl || requestOriginOf(headers, request.url);
  if (!isAllowedOrigin(headers.get("origin"), requestOrigin, configuredPublicUrl, hostedDemo)) {
    return Response.json({ ok: false, error: "Cross-origin requests are not allowed." }, { status: 403 });
  }

  const hostname = trustedHostnameOf(
    configuredPublicUrl,
    headers.get("host") || new URL(request.url).host,
  );
  const db = getInvoiceDb();
  const now = unixNow();
  const dayStart = dayStartUtc(now);
  const lastRunAt = Number(db.kvGet("demo_last_run_at") ?? 0);
  const dailyCap = demoDailyRuns();
  const runsToday = db.countDemoRunsSince(dayStart);
  const agent = getDemoAgent();
  // Per-client cap: one address cannot spend the whole daily budget. Only a
  // hash of the address is stored.
  const ipHash = ipHashOf(clientIpOf(headers) || "unknown", configuredPublicUrl || "passport402-demo");
  const ipDailyCap = demoIpDailyRuns();
  const ipRunsToday = db.countDemoIpRunsSince(ipHash, dayStart);

  // Cheap checks first: host, origin, lock, cooldown, caps, key. No RPC calls yet.
  const cheap = evaluateDemoGate({
    hostname,
    hostedDemo,
    running: getDemoProcessState().running,
    now,
    lastRunAt,
    runsToday,
    dailyCap,
    ipRunsToday,
    ipDailyCap,
    agentConfigured: agent !== null,
    agentFundsOk: true,
    ethFloatOk: true,
    vault7: 1n,
    price7: 0n,
  });
  if (!cheap.ok) return blocked(cheap);

  setDemoRunning(true);
  try {
    let health;
    try {
      health = await getHealth();
    } catch (error) {
      return Response.json(
        {
          ok: false,
          error: `Health check failed: ${error instanceof Error ? error.message : String(error)}`,
        },
        { status: 503 },
      );
    }

    const gate = evaluateDemoGate({
      hostname,
      hostedDemo,
      running: false,
      now,
      lastRunAt,
      runsToday,
      dailyCap,
      ipRunsToday,
      ipDailyCap,
      agentConfigured: agent !== null,
      agentFundsOk: health.checks.agentFundsOk,
      ethFloatOk: health.checks.ethFloatOk,
      vault7: BigInt(health.vault7),
      price7: BigInt(getDeployment().demo.price7),
    });
    if (!gate.ok) return blocked(gate);

    db.kvSet("demo_last_run_at", String(now));
    db.insertDemoRun({ at: now, status: "running" });
    db.insertDemoIpRun(ipHash, now);

    try {
      const result = await runDemoCall(publicUrl() || requestOrigin);
      const finishedAt = unixNow();
      db.kvSet("demo_last_run_at", String(finishedAt));
      if (result.status === 200) {
        db.insertDemoRun({ at: finishedAt, invoiceId: result.invoiceId ?? null, status: "ok" });
        return Response.json({
          ok: true,
          status: result.status,
          invoiceId: result.invoiceId ?? null,
          baseTx: result.baseTx ?? null,
          stellarTx: result.stellarTx ?? null,
          lzGuid: result.lzGuid ?? null,
          links: result.links,
          body: result.body,
        });
      }
      db.insertDemoRun({
        at: finishedAt,
        invoiceId: result.invoiceId ?? null,
        status: "failed",
        error: `HTTP ${result.status}`.slice(0, 300),
      });
      return Response.json(
        {
          ok: false,
          status: result.status,
          invoiceId: result.invoiceId ?? null,
          baseTx: result.baseTx ?? null,
          links: result.links,
          error: result.text || `Request ended with status ${result.status}.`,
        },
        { status: 502 },
      );
    } catch (error) {
      const finishedAt = unixNow();
      db.kvSet("demo_last_run_at", String(finishedAt));
      const message = error instanceof Error ? error.message : String(error);
      db.insertDemoRun({ at: finishedAt, status: "failed", error: message.slice(0, 300) });
      const receipt = (error as { invoiceId?: string }).invoiceId;
      return Response.json(
        {
          ok: false,
          error: message,
          invoiceId: receipt ?? null,
          links: receipt ? { receipt: links.receiptApi(receipt), receiptPage: links.receiptPage(receipt) } : null,
        },
        { status: 502 },
      );
    }
  } finally {
    setDemoRunning(false);
  }
}
