"use client";

import { useState } from "react";

/** Send one missed-fill test alert; the API route checks operator auth again. */
export default function OperatorTestAlertButton() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function send() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/operator/missed-fill/test", {
        method: "POST",
        credentials: "same-origin",
      });
      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        error?: string;
      };
      if (data.ok) {
        setMessage("Test alert sent. Check the ntfy topic.");
      } else {
        setMessage(data.message || data.error || `Test alert failed with HTTP ${response.status}.`);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="retry-delivery">
      <button className="btn btn-sm" type="button" onClick={() => void send()} disabled={busy}>
        {busy ? "Sending test alert…" : "Send test alert"}
      </button>
      {message ? (
        <span className="run-hint" role="status" aria-live="polite">
          {message}
        </span>
      ) : null}
    </div>
  );
}
