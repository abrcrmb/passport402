import {
  getDeployment,
  getDemoAgent,
  getDemoProcessState,
  setDemoRunning,
  getHealth,
} from "@/lib/chain";
import {
  DEMO_RESOURCES,
  isDemoResource,
  PassportTimeoutError,
  runDemoCall,
  type DemoResource,
} from "@/lib/demo-agent";
import { retryInvoiceDelivery } from "@/lib/retry-delivery";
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

  let resource: DemoResource = "asset-report";
  const rawBody = await request.text();
  if (rawBody.trim().length > 0) {
    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return Response.json({ ok: false, error: "Request body must be JSON." }, { status: 400 });
    }
    if (body && typeof body === "object" && "resource" in body) {
      const requested = (body as { resource?: unknown }).resource;
      if (requested !== undefined) {
        if (!isDemoResource(requested)) {
          return Response.json(
            { ok: false, error: "Unknown resource. Use asset-report, account-summary or latest-ledger." },
            { status: 400 },
          );
        }
        resource = requested;
      }
    }
  }
  const resourcePath = DEMO_RESOURCES[resource];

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
      const result = await runDemoCall(publicUrl() || requestOrigin, resource);
      const finishedAt = unixNow();
      db.kvSet("demo_last_run_at", String(finishedAt));
      if (result.status === 200) {
        db.insertDemoRun({ at: finishedAt, invoiceId: result.invoiceId ?? null, status: "ok" });
        return Response.json({
          ok: true,
          status: result.status,
          resource: resourcePath,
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
          resource: resourcePath,
          invoiceId: result.invoiceId ?? null,
          baseTx: result.baseTx ?? null,
          links: result.links,
          error: result.text || `Request ended with status ${result.status}.`,
        },
        { status: 502 },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const timedOut = error instanceof PassportTimeoutError;
      const invoiceId = (error as { invoiceId?: string }).invoiceId?.toLowerCase() ?? null;
      const baseTx = (error as { baseTx?: string }).baseTx?.toLowerCase() ?? null;

      // The payment proof reached the seller (status proof_received) but the
      // LayerZero message is late, usually because of a Stellar fee surge.
      // Try to deliver it from the server and serve the report, no second pay.
      let retry = null;
      if (timedOut && invoiceId) {
        retry = await retryInvoiceDelivery({
          invoiceId,
          baseUrl: publicUrl() || requestOrigin,
          waitForVerificationMs: 8_000,
          source: "demo",
        });
        if (retry.served) {
          const doneAt = unixNow();
          db.kvSet("demo_last_run_at", String(doneAt));
          db.insertDemoRun({ at: doneAt, invoiceId, status: "ok" });
          return Response.json({
            ok: true,
            recovered: true,
            status: 200,
            resource: resourcePath,
            invoiceId,
            baseTx: retry.baseTx ?? baseTx,
            stellarTx: retry.stellarTx ?? null,
            lzGuid: retry.lzGuid ?? null,
            links: retry.links,
            body: retry.body,
          });
        }
      }

      const finishedAt = unixNow();
      db.kvSet("demo_last_run_at", String(finishedAt));
      const pending = timedOut && Boolean(invoiceId);
      const recordError = (retry?.message ?? message).slice(0, 300);
      db.insertDemoRun({
        at: finishedAt,
        invoiceId,
        status: pending ? "pending" : "failed",
        error: recordError,
      });
      const linkSet = invoiceId
        ? {
            receipt: links.receiptApi(invoiceId),
            receiptPage: links.receiptPage(invoiceId),
            ...(baseTx ? { base: links.arbTx(baseTx), lzScan: links.lzScan(baseTx) } : {}),
            ...(retry?.stellarTx ? { stellar: links.stellarTx(retry.stellarTx) } : {}),
          }
        : null;
      if (pending) {
        return Response.json(
          {
            ok: false,
            pending: true,
            status: "pending",
            resource: resourcePath,
            error:
              "Payment was sent on Arbitrum and is waiting for Stellar delivery. Do not pay again. Open the receipt and choose Retry delivery to settle this same invoice.",
            invoiceId,
            baseTx,
            links: linkSet,
            retry: retry
              ? { reason: retry.reason, message: retry.message, delivered: retry.delivered }
              : null,
          },
          { status: 502, headers: { "cache-control": "no-store" } },
        );
      }
      return Response.json(
        {
          ok: false,
          error: message,
          resource: resourcePath,
          invoiceId,
          baseTx,
          links: linkSet,
        },
        { status: 502 },
      );
    }
  } finally {
    setDemoRunning(false);
  }
}
