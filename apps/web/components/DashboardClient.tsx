"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { links } from "@/lib/links";
import BrowserWalletPay from "./BrowserWalletPay";

const CONFETTI_COLORS = ["#ff7a1a", "#3d9ad0", "#17191b", "#1c7c4a", "#ffd166"];

type DemoResource = "asset-report" | "account-summary" | "latest-ledger";

const DEMO_RESOURCES: { id: DemoResource; path: string; blurb: string }[] = [
  {
    id: "asset-report",
    path: "/api/premium/asset-report",
    blurb: "a Stellar asset report",
  },
  {
    id: "account-summary",
    path: "/api/premium/account-summary",
    blurb: "a live Stellar account summary",
  },
  {
    id: "latest-ledger",
    path: "/api/premium/latest-ledger",
    blurb: "the latest closed Stellar ledger",
  },
];

interface Health {
  ok: boolean;
  network: string;
  router: string;
  settlement: string;
  seller: string;
  ethFloatEth: string;
  usdcCollected6: string;
  vaultUsdc: string;
  vault7: string;
  peersOk: boolean;
  agent: { configured: boolean; address: string | null; usdc6: string; ethWei: string };
  retryExecutor: {
    configured: boolean;
    address: string | null;
    xlmStroops: string;
    xlm: string;
    low: boolean;
    error: string | null;
  };
  retryGuard: {
    ok: boolean;
    configured: boolean;
    reason: string | null;
    message: string | null;
    maxFeeXlm: string;
    reserveXlm: string;
    dailySpendXlm: string;
    spentXlm: string;
    remainingSpendXlm: string;
    maxNextFeeXlm: string;
    attempts: number;
    dailyMaxAttempts: number;
    day: string;
  };
  x402Facilitator: {
    endpoints: {
      url: string;
      role: "primary" | "fallback";
      circuit: "closed" | "open" | "half_open";
      healthy: boolean | null;
      consecutiveFailures: number;
      lastCheckedAtMs: number | null;
      openUntilMs: number | null;
      lastError: string | null;
    }[];
  };
  backgroundRetry: {
    enabled: boolean;
    configured: boolean;
    intervalMs: number;
    windowSeconds: number;
    maxAttempts: number;
    maxPerSweep: number;
    minSpacingSeconds: number;
    lastSweep: {
      atIso: string;
      ran: boolean;
      skipped: string | null;
      scanned: number;
      candidates: number;
      attempted: number;
      served: number;
      message: string | null;
    } | null;
  };
  checks: { ethFloatOk: boolean; vaultOk: boolean; peersOk: boolean; agentFundsOk: boolean };
  errors: string[];
}

interface InvoiceSummary {
  invoiceId: string;
  status: string;
  amount6: string;
  createdAtIso: string;
  baseTx: string | null;
  receiptPage: string;
  links: { base: string | null; lzScan: string | null; stellar: string | null };
}

interface DashboardState {
  fetchedAt: string;
  health: Health;
  demo: {
    enabled: boolean;
    reason: string | null;
    cooldownSeconds: number;
    running: boolean;
    dailyRuns: number;
    dailyCap: number;
  };
  invoices: InvoiceSummary[];
}

interface RunResult {
  ok: boolean;
  status?: number | string;
  pending?: boolean;
  recovered?: boolean;
  resource?: string | null;
  invoiceId?: string | null;
  baseTx?: string | null;
  stellarTx?: string | null;
  error?: string;
  links?: {
    base?: string | null;
    lzScan?: string | null;
    stellar?: string | null;
    receipt?: string | null;
    receiptPage?: string | null;
  } | null;
  retry?: { reason?: string; message?: string; delivered?: boolean } | null;
}

function formatUsdc6(raw: string): string {
  const n = Number(raw) / 1_000_000;
  return Number.isFinite(n) ? `${n.toFixed(3)} USDC` : "0 USDC";
}

function formatEth(wei: string): string {
  const n = Number(wei) / 1e18;
  return Number.isFinite(n) ? `${n.toFixed(5)} ETH` : "0 ETH";
}

function short(value: string | null | undefined): string {
  if (!value) return "—";
  if (value.length <= 14) return value;
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

function healthLabel(ok: boolean): string {
  return ok ? "OK" : "Check";
}

function progressMessage(seconds: number): string {
  if (seconds < 4) return "Sending 0.25 USDC on Arbitrum";
  if (seconds < 16) return "Waiting for LayerZero delivery";
  return "Waiting for Stellar settlement";
}

export default function DashboardClient() {
  const [state, setState] = useState<DashboardState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<RunResult | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [resource, setResource] = useState<DemoResource>("asset-report");
  const [localCooldown, setLocalCooldown] = useState(0);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/dashboard/state", { cache: "no-store" });
      const data = (await response.json()) as DashboardState & { error?: string };
      if (!response.ok) throw new Error(data.error || `State request failed (${response.status}).`);
      setState(data);
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => {
    void load();
    pollRef.current = setInterval(() => {
      void load();
    }, 4000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [load]);

  useEffect(() => {
    if (localCooldown <= 0) return;
    const timer = setTimeout(() => setLocalCooldown((v) => Math.max(0, v - 1)), 1000);
    return () => clearTimeout(timer);
  }, [localCooldown]);

  useEffect(() => {
    if (!running) return;
    setElapsed(0);
    const timer = setInterval(() => setElapsed((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [running]);

  async function runDemo() {
    if (running) return;
    setRunning(true);
    setElapsed(0);
    setRunError(null);
    setResult(null);
    try {
      const response = await fetch("/api/demo/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resource }),
      });
      const data = (await response.json()) as RunResult & { retryAfter?: number };
      if (!response.ok || !data.ok) {
        setRunError(data.error || `Paid request failed (${response.status}).`);
        if (data.invoiceId || data.pending) setResult(data);
        if (data.retryAfter) setLocalCooldown(data.retryAfter);
      } else {
        setResult(data);
        setLocalCooldown(20);
      }
    } catch (error) {
      setRunError(error instanceof Error ? error.message : String(error));
    } finally {
      setRunning(false);
      void load();
    }
  }

  const health = state?.health;
  const x402Endpoints = health?.x402Facilitator?.endpoints ?? [];
  const x402CircuitOpen = x402Endpoints.some((endpoint) => endpoint.circuit === "open");
  const x402Unhealthy = x402Endpoints.some((endpoint) => endpoint.healthy === false);
  const x402AllHealthy =
    x402Endpoints.length > 0 &&
    x402Endpoints.every((endpoint) => endpoint.healthy === true && endpoint.circuit === "closed");
  const x402Summary = x402Endpoints
    .map(
      (endpoint) =>
        `${endpoint.role} ${endpoint.circuit}${
          endpoint.healthy === true
            ? ", healthy"
            : endpoint.healthy === false
              ? `, ${endpoint.consecutiveFailures} failure${endpoint.consecutiveFailures === 1 ? "" : "s"}`
              : ", unchecked"
        }`,
    )
    .join(" · ");
  const demo = state?.demo;
  const busy = running || Boolean(demo?.running);
  const cooldown = busy ? 0 : Math.max(localCooldown, demo?.cooldownSeconds ?? 0);
  const blockedReason = demo?.reason ?? (loadError ? "State is unavailable." : null);
  const disabled = busy || cooldown > 0 || !demo?.enabled || !health;

  const buttonLabel = running
    ? "Running a paid request"
    : demo?.running
      ? "Another run is in progress"
      : cooldown > 0
        ? `Run again in ${cooldown} s`
        : "Run a paid request";

  const hint = blockedReason
    ? blockedReason
    : demo
      ? cooldown > 0
        ? `Next run in ${cooldown} s. ${demo.dailyRuns} of ${demo.dailyCap} runs used today.`
        : `${demo.dailyRuns} of ${demo.dailyCap} runs used today.`
      : null;

  const stellarLink = result?.links?.stellar ?? (result?.stellarTx ? links.stellarTx(result.stellarTx) : null);
  const selectedResource = DEMO_RESOURCES.find((item) => item.id === resource) ?? DEMO_RESOURCES[0]!;
  const servedResource = result?.resource ?? selectedResource.path;

  return (
    <>
      <div className="dash-top">
        <section className="run-panel" aria-label="Run a paid request" aria-busy={busy}>
          {result?.ok ? (
            <div className="confetti" aria-hidden="true">
              {Array.from({ length: 22 }).map((_, i) => {
                const angle = (i / 22) * Math.PI * 2;
                const distance = 70 + (i % 3) * 38;
                return (
                  <i
                    key={i}
                    style={
                      {
                        "--dx": `${Math.cos(angle) * distance + 60}px`,
                        "--dy": `${Math.sin(angle) * distance - 24}px`,
                        "--rot": `${(i % 2 ? 1 : -1) * (160 + i * 14)}deg`,
                        "--delay": `${(i % 4) * 35}ms`,
                        "--c": CONFETTI_COLORS[i % CONFETTI_COLORS.length],
                      } as CSSProperties
                    }
                  />
                );
              })}
            </div>
          ) : null}
          <div className="run-head">
            <span>Demo run</span>
            <span className="price">0.25 USDC</span>
          </div>
          <div className="run-body">
            <p>
              Calls <code className="mono">GET {selectedResource.path}</code> and returns {selectedResource.blurb}.
              Takes about 30 seconds.
            </p>
            <div className="run-endpoint">
              <label htmlFor="demo-resource">Paid endpoint</label>
              <select
                id="demo-resource"
                className="run-select"
                value={resource}
                onChange={(event) => setResource(event.target.value as DemoResource)}
                disabled={busy}
              >
                {DEMO_RESOURCES.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.path}
                  </option>
                ))}
              </select>
            </div>
            <div className="run-actions">
              <button
                type="button"
                className={`btn btn-red run-btn${running ? " is-running" : ""}`}
                onClick={() => void runDemo()}
                disabled={disabled}
              >
                {running ? <span className="spinner" aria-hidden="true" /> : null}
                {buttonLabel}
              </button>
              {hint ? <span className="run-hint">{hint}</span> : null}
            </div>

            <BrowserWalletPay resource={resource} disabled={busy} onPaid={() => void load()} />

            {busy ? (
              <p className="run-progress" role="status" aria-live="polite">
                {running ? `${progressMessage(elapsed)}… ${elapsed} s` : "A paid request is already running…"}
              </p>
            ) : null}

            {runError && !result?.pending ? (
              <div className="run-result">
                <div className="run-error" role="alert">
                  {runError}
                </div>
                {result?.invoiceId ? (
                  <div className="run-links">
                    <a className="btn btn-sm" href={`/receipt/${result.invoiceId}`}>
                      Open receipt
                    </a>
                  </div>
                ) : null}
              </div>
            ) : null}

            {result?.pending ? (
              <div className="run-result" aria-live="polite">
                <h3 className="result-title">
                  {result.retry?.delivered ? "Payment settled — report not served yet" : "Payment proven — delivery delayed"}
                </h3>
                <p className="result-summary">
                  {result.retry?.delivered
                    ? "Stellar recorded the payment, but the API did not return the report yet. Do not pay again: open the receipt and retry delivery."
                    : "0.25 USDC was paid on Arbitrum, but LayerZero delivery to Stellar is delayed, usually by a Stellar fee surge. Do not pay again: open the receipt and choose Retry delivery to settle this same invoice."}
                </p>
                <div className="pipeline">
                  <span className="chip done">402 challenged</span>
                  <span className="chip done">paid on Arbitrum</span>
                  <span className={`chip ${result.retry?.delivered ? "done" : "fail"}`}>
                    {result.retry?.delivered ? "settled on Stellar" : "waiting for LayerZero"}
                  </span>
                  <span className="chip">200 OK waiting</span>
                </div>
                <div className="run-links">
                  {result.invoiceId ? (
                    <a className="btn btn-sm btn-primary" href={`/receipt/${result.invoiceId}`}>
                      Open receipt and retry
                    </a>
                  ) : null}
                  {result.links?.base ? (
                    <a className="btn btn-sm" href={result.links.base} target="_blank" rel="noreferrer">
                      Arbiscan
                    </a>
                  ) : null}
                  {result.links?.lzScan ? (
                    <a className="btn btn-sm" href={result.links.lzScan} target="_blank" rel="noreferrer">
                      LayerZero Scan
                    </a>
                  ) : null}
                </div>
              </div>
            ) : null}

            {result?.ok ? (
              <div className="run-result" aria-live="polite">
                <h3 className="result-title">Paid and served</h3>
                <p className="result-summary">
                  The API returned <code className="mono">{servedResource}</code> after Stellar confirmed the payment.
                  Invoice {short(result.invoiceId)}.
                </p>
                <div className="pipeline">
                  <span className="chip done">402 challenged</span>
                  <span className="chip done">paid on Arbitrum</span>
                  <span className="chip done">settled on Stellar</span>
                  <span className="chip done">200 OK</span>
                </div>
                <div className="run-links">
                  {result.invoiceId ? (
                    <a className="btn btn-sm btn-primary" href={`/receipt/${result.invoiceId}`}>
                      Open receipt
                    </a>
                  ) : null}
                  {result.invoiceId ? (
                    <a className="btn btn-sm" href={`/verify?invoice=${result.invoiceId}`}>
                      Verify on Stellar
                    </a>
                  ) : null}
                  {result.links?.base ? (
                    <a className="btn btn-sm" href={result.links.base} target="_blank" rel="noreferrer">
                      Arbiscan
                    </a>
                  ) : null}
                  {result.links?.lzScan ? (
                    <a className="btn btn-sm" href={result.links.lzScan} target="_blank" rel="noreferrer">
                      LayerZero Scan
                    </a>
                  ) : null}
                  {stellarLink ? (
                    <a className="btn btn-sm" href={stellarLink} target="_blank" rel="noreferrer">
                      Stellar Expert
                    </a>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </section>

        <section aria-label="Network health">
          <div className="health-grid">
            <article className="health-card">
              <span className="k">
                Router ETH float
                <span className={`status-tag ${health ? (health.checks.ethFloatOk ? "ok" : "bad") : ""}`}>
                  {health ? healthLabel(health.checks.ethFloatOk) : "…"}
                </span>
              </span>
              <span className="v">{health ? health.ethFloatEth : "—"} ETH</span>
              <span className="sub">Min 0.005 ETH. Pays the LayerZero fee.</span>
            </article>
            <article className="health-card">
              <span className="k">
                Settlement vault
                <span className={`status-tag ${health ? (health.checks.vaultOk ? "ok" : "bad") : ""}`}>
                  {health ? healthLabel(health.checks.vaultOk) : "…"}
                </span>
              </span>
              <span className="v">{health ? health.vaultUsdc : "—"} USDC</span>
              <span className="sub">Stellar USDC held by PassportSettlement.</span>
            </article>
            <article className="health-card">
              <span className="k">
                Demo agent
                <span className={`status-tag ${health ? (health.checks.agentFundsOk ? "ok" : "bad") : ""}`}>
                  {health ? healthLabel(health.checks.agentFundsOk) : "…"}
                </span>
              </span>
              <span className="v">{health ? formatUsdc6(health.agent.usdc6) : "—"}</span>
              <span className="sub">
                {health ? `${formatEth(health.agent.ethWei)} on ${short(health.agent.address)}` : "—"}
              </span>
            </article>
            <article className="health-card">
              <span className="k">
                Peers
                <span className={`status-tag ${health ? (health.checks.peersOk ? "ok" : "bad") : ""}`}>
                  {health ? healthLabel(health.checks.peersOk) : "…"}
                </span>
              </span>
              <span className="v">{health ? (health.checks.peersOk ? "Linked" : "Broken") : "—"}</span>
              <span className="sub">Stellar settlement peer on the Arbitrum router.</span>
            </article>
            <article className="health-card">
              <span className="k">
                Retry executor
                <span
                  className={`status-tag ${
                    health
                      ? !health.retryExecutor.configured
                        ? ""
                        : health.retryExecutor.error || health.retryExecutor.low
                          ? "bad"
                          : "ok"
                      : ""
                  }`}
                >
                  {health
                    ? !health.retryExecutor.configured
                      ? "Off"
                      : health.retryExecutor.error
                        ? "Error"
                        : health.retryExecutor.low
                          ? "Low"
                          : "OK"
                    : "…"}
                </span>
              </span>
              <span className="v">{health && health.retryExecutor.configured ? `${health.retryExecutor.xlm} XLM` : "—"}</span>
              <span className="sub">
                {health
                  ? health.retryExecutor.configured
                    ? `${short(health.retryExecutor.address)} pays lz_receive retries. Warn below 5 XLM.`
                    : (health.retryExecutor.error ?? "STELLAR_RETRY_SECRET and STELLAR_RETRY_KMS_KEY_ID are not set. Server retry is off.")
                  : "—"}
              </span>
            </article>
            <article className="health-card">
              <span className="k">
                Retry spend guard
                <span
                  className={`status-tag ${
                    health
                      ? !health.retryGuard.configured
                        ? ""
                        : health.retryGuard.ok
                          ? "ok"
                          : "bad"
                      : ""
                  }`}
                >
                  {health
                    ? !health.retryGuard.configured
                      ? "Off"
                      : health.retryGuard.ok
                        ? "OK"
                        : "Limited"
                    : "…"}
                </span>
              </span>
              <span className="v">
                {health && health.retryGuard.configured
                  ? `${health.retryGuard.remainingSpendXlm} XLM left today`
                  : "—"}
              </span>
              <span className="sub">
                {health
                  ? health.retryGuard.message ??
                    `Max fee ${health.retryGuard.maxFeeXlm} XLM per retry, reserve ${health.retryGuard.reserveXlm} XLM, daily cap ${health.retryGuard.dailySpendXlm} XLM. ${health.retryGuard.attempts} of ${health.retryGuard.dailyMaxAttempts} attempts used (${health.retryGuard.day} UTC).`
                  : "—"}
              </span>
            </article>
            <article className="health-card">
              <span className="k">
                x402 facilitators
                <span
                  className={`status-tag ${
                    health
                      ? x402CircuitOpen || x402Unhealthy
                        ? "bad"
                        : x402AllHealthy
                          ? "ok"
                          : ""
                      : ""
                  }`}
                >
                  {health
                    ? x402CircuitOpen
                      ? "Open"
                      : x402Unhealthy
                        ? "Check"
                        : x402AllHealthy
                          ? "OK"
                          : "Idle"
                    : "…"}
                </span>
              </span>
              <span className="v">
                {health
                  ? x402Endpoints.length === 1
                    ? "1 provider"
                    : `${x402Endpoints.length} providers`
                  : "—"}
              </span>
              <span className="sub">
                {health
                  ? x402Summary || "No facilitator configured."
                  : "—"}
              </span>
            </article>
            <article className="health-card">
              <span className="k">
                Background retry
                <span
                  className={`status-tag ${
                    health
                      ? !health.backgroundRetry.enabled || !health.backgroundRetry.configured
                        ? ""
                        : health.backgroundRetry.lastSweep?.ran
                          ? "ok"
                          : ""
                      : ""
                  }`}
                >
                  {health
                    ? !health.backgroundRetry.enabled
                      ? "Off"
                      : !health.backgroundRetry.configured
                        ? "Off"
                        : health.backgroundRetry.lastSweep?.ran
                          ? "OK"
                          : "Idle"
                    : "…"}
                </span>
              </span>
              <span className="v">
                {health && health.backgroundRetry.enabled
                  ? `Every ${Math.round(health.backgroundRetry.intervalMs / 1000)} s`
                  : "—"}
              </span>
              <span className="sub">
                {health
                  ? !health.backgroundRetry.enabled
                    ? "BACKGROUND_RETRY=0."
                    : !health.backgroundRetry.configured
                      ? "STELLAR_RETRY_SECRET and STELLAR_RETRY_KMS_KEY_ID are not set. Background retry is off."
                      : health.backgroundRetry.lastSweep
                        ? `Last sweep ${health.backgroundRetry.lastSweep.atIso}: ${
                            health.backgroundRetry.lastSweep.ran
                              ? `${health.backgroundRetry.lastSweep.attempted} attempted, ${health.backgroundRetry.lastSweep.served} served.`
                              : `skipped (${health.backgroundRetry.lastSweep.skipped ?? "unknown"}).` +
                                (health.backgroundRetry.lastSweep.message
                                  ? ` ${health.backgroundRetry.lastSweep.message}`
                                  : "")
                          }`
                        : `No sweep recorded yet. Up to ${health.backgroundRetry.maxPerSweep} invoices per sweep, ${health.backgroundRetry.maxAttempts} attempts per invoice, ${Math.round(health.backgroundRetry.windowSeconds / 60)} min window.`
                  : "—"}
              </span>
            </article>
          </div>
          {health && health.errors.length > 0 ? (
            <p className="run-hint" style={{ marginTop: 10 }}>
              Read error: {health.errors[0]}
            </p>
          ) : null}
        </section>
      </div>

      <section className="panel" aria-label="Recent calls">
        <div className="panel-head">
          <span>Recent calls</span>
          <span className="count">{state ? `${state.invoices.length} shown` : "loading"}</span>
        </div>
        {state && state.invoices.length === 0 ? (
          <div className="empty">No paid requests yet. Run one to see it here.</div>
        ) : (
          <div className="invoice-list">
            {(state?.invoices ?? []).map((invoice) => (
              <div className="invoice-row" key={invoice.invoiceId}>
                <span className={`status-badge ${invoice.status}`}>{invoice.status.replace("_", " ")}</span>
                <span className="id">{short(invoice.invoiceId)}</span>
                <span className="time">{invoice.createdAtIso}</span>
                <span className="row-links">
                  <a className="btn btn-sm" href={invoice.receiptPage}>
                    Open receipt
                  </a>
                  {invoice.links.base ? (
                    <a className="btn btn-sm" href={invoice.links.base} target="_blank" rel="noreferrer">
                      Arbiscan
                    </a>
                  ) : null}
                  {invoice.links.lzScan ? (
                    <a className="btn btn-sm" href={invoice.links.lzScan} target="_blank" rel="noreferrer">
                      LayerZero Scan
                    </a>
                  ) : null}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
