import { getDeployment, getDemoAgent, getDemoProcessState, setDemoRunning, getDashboardState } from "@/lib/chain";
import { runDemoCall } from "@/lib/demo-agent";
import { getInvoiceDb } from "@/lib/db";
import { demoDailyRuns, hostedDemoEnabled, publicUrl } from "@/lib/env";
import { unixNow } from "@/lib/format";
import { links } from "@/lib/links";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

const COOLDOWN_SECONDS = 20;
const PRICE6 = 250_000n;

function localHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "0.0.0.0" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

function hostnameOf(hostHeader: string): string {
  if (hostHeader.startsWith("[")) return hostHeader.slice(0, hostHeader.indexOf("]") + 1);
  return hostHeader.split(":")[0] ?? "";
}

export async function POST(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const hostHeader = request.headers.get("host") || url.host;
  const proto = request.headers.get("x-forwarded-proto") || url.protocol.replace(":", "");
  const requestOrigin = `${proto}://${hostHeader}`;
  if (!localHost(hostnameOf(hostHeader)) && !hostedDemoEnabled()) {
    return Response.json({ ok: false, error: "The demo button is disabled on this host." }, { status: 403 });
  }
  if (getDemoProcessState().running) {
    return Response.json({ ok: false, error: "A demo run is already in progress." }, { status: 409 });
  }

  const db = getInvoiceDb();
  const now = unixNow();
  const lastRunAt = Number(db.kvGet("demo_last_run_at") ?? 0);
  if (lastRunAt && now - lastRunAt < COOLDOWN_SECONDS) {
    const wait = COOLDOWN_SECONDS - (now - lastRunAt);
    return Response.json(
      { ok: false, error: `Cooldown: wait ${wait} s.`, retryAfter: wait },
      { status: 429, headers: { "Retry-After": String(wait) } },
    );
  }

  const date = new Date();
  const dayStart = Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 1000);
  const cap = demoDailyRuns();
  const runsToday = db.countDemoRunsSince(dayStart);
  if (runsToday >= cap) {
    return Response.json({ ok: false, error: "Demo paused: daily run limit reached." }, { status: 429 });
  }

  const agent = getDemoAgent();
  if (!agent) {
    return Response.json({ ok: false, error: "Demo paused: demo agent key is not set." }, { status: 503 });
  }

  try {
    const state = await getDashboardState();
    if (!state.health.checks.agentFundsOk) {
      return Response.json(
        { ok: false, error: "Demo paused: low test funds. The demo agent needs test ETH and 0.25 test USDC." },
        { status: 503 },
      );
    }
    if (!state.health.checks.ethFloatOk) {
      return Response.json({ ok: false, error: "Demo paused: router ETH float is low." }, { status: 503 });
    }
    if (BigInt(state.health.vault7) < BigInt(getDeployment().demo.price7)) {
      return Response.json({ ok: false, error: "Demo paused: settlement vault USDC is low." }, { status: 503 });
    }
  } catch (error) {
    return Response.json(
      { ok: false, error: `Health check failed: ${error instanceof Error ? error.message : String(error)}` },
      { status: 503 },
    );
  }

  setDemoRunning(true);
  db.kvSet("demo_last_run_at", String(now));
  db.insertDemoRun({ at: now, status: "running" });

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
  } finally {
    setDemoRunning(false);
  }
}
