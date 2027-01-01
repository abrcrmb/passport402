import { describe, expect, it } from "vitest";
import { APP_TABLE_SPECS, insertTableRows, PG_INSERT_BATCH_SIZE } from "../lib/app-data";

function fakeClient() {
  const calls: { sql: string; params: unknown[] }[] = [];
  return {
    calls,
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return { rows: [] };
    },
  };
}

describe("batched Postgres inserts", () => {
  it("splits rows into parameterized batches and normalizes values", async () => {
    const client = fakeClient();
    const rows = Array.from({ length: PG_INSERT_BATCH_SIZE * 2 + 1 }, (_, index) => ({
      key: `k${index}`,
      value: index === 0 ? null : `v${index}`,
    }));
    const count = await insertTableRows(client, "kv", rows);
    expect(count).toBe(201);
    expect(client.calls).toHaveLength(3);
    expect(client.calls.map((call) => call.params.length / 2)).toEqual([100, 100, 1]);
    expect(client.calls[0]?.sql).toContain('INSERT INTO "kv" ("key", "value") VALUES');
    expect(client.calls[0]?.sql).toContain("($1, $2)");
    expect(client.calls[2]?.sql).toContain("($1, $2)");
    expect(client.calls[2]?.params).toEqual(["k200", "v200"]);
  });

  it("supports a validated schema prefix and rejects unsafe or empty batches", async () => {
    const client = fakeClient();
    await insertTableRows(client, "demo_ip_runs", [{ ip_hash: "a".repeat(64), at: 123 }], { schema: "restore_check_1" });
    expect(client.calls[0]?.sql).toContain('INSERT INTO "restore_check_1"."demo_ip_runs" ("ip_hash", "at")');
    expect(client.calls[0]?.params).toEqual(["a".repeat(64), "123"]);
    expect(APP_TABLE_SPECS.kv.columns).toEqual(["key", "value"]);
    await expect(insertTableRows(client, "kv", [], { schema: "bad schema" })).rejects.toThrow(/Schema name is not safe/);
    await expect(insertTableRows(client, "kv", [], { batchSize: 0 })).rejects.toThrow(/Batch size/);
    expect(await insertTableRows(client, "kv", [])).toBe(0);
    expect(client.calls).toHaveLength(1);
  });
});
