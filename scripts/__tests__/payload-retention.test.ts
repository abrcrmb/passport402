import { describe, expect, it } from "vitest";
import {
  planPayloadRetention,
  retentionCutoffSeconds,
  RETRY_NOTE_PREFIX,
} from "../lib/retention";

const NOW = 1_800_000_000;
const CUTOFF = retentionCutoffSeconds(NOW, 7);

describe("payload and retry-note retention", () => {
  it("computes a cutoff and rejects invalid day counts", () => {
    expect(CUTOFF).toBe(NOW - 7 * 86_400);
    expect(() => retentionCutoffSeconds(NOW, 0)).toThrow(/greater than zero/);
    expect(() => retentionCutoffSeconds(NaN, 7)).toThrow(/finite/);
  });

  it("selects only old served payloads and old retry notes", () => {
    const plan = planPayloadRetention(
      [
        { id: "old", status: "served", served_at: CUTOFF - 1, served_payload: '{"a":1}' },
        { id: "edge", status: "served", served_at: CUTOFF, served_payload: '{"a":1}' },
        { id: "new", status: "served", served_at: NOW, served_payload: '{"a":1}' },
        { id: "empty", status: "served", served_at: CUTOFF - 10, served_payload: null },
        { id: "paid", status: "paid", served_at: CUTOFF - 10, served_payload: '{"a":1}' },
        { id: "challenged", status: "challenged", served_at: null, served_payload: '{"a":1}' },
      ],
      [
        { key: `${RETRY_NOTE_PREFIX}old`, value: JSON.stringify({ at: CUTOFF - 1 }) },
        { key: `${RETRY_NOTE_PREFIX}edge`, value: JSON.stringify({ at: CUTOFF }) },
        { key: `${RETRY_NOTE_PREFIX}bad`, value: "not json" },
        { key: "bg_retry_status", value: JSON.stringify({ at: 1 }) },
        { key: "retry_budget", value: JSON.stringify({ at: 1 }) },
      ],
      CUTOFF,
    );
    expect(plan.invoiceIds).toEqual(["old"]);
    expect(plan.retryNoteKeys).toEqual([`${RETRY_NOTE_PREFIX}old`]);
  });
});
