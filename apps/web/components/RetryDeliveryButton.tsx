"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/** Retry LayerZero delivery for a proven payment; no second payment is made. */
export default function RetryDeliveryButton({ invoiceId }: { invoiceId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function retry() {
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/passport/receipt/${invoiceId}/retry`, { method: "POST" });
      const data = (await response.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
      setMessage(data.message || data.error || `Retry ended with HTTP ${response.status}.`);
      if (data.ok) router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="retry-delivery">
      <button className="btn btn-sm btn-primary" type="button" onClick={() => void retry()} disabled={busy}>
        {busy ? "Retrying delivery…" : "Retry delivery"}
      </button>
      {message ? (
        <span className="run-hint" role="status" aria-live="polite">
          {message}
        </span>
      ) : null}
    </div>
  );
}
