import { afterEach, describe, expect, it, vi } from "vitest";
import { getLatestLedger } from "../lib/horizon";

const HASH = "f7941149aea1fa2149fc0c18760cd641d14cbe3045be27569b5b742577abf1b4";

const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
  Response.json({
    _embedded: {
      records: [
        {
          id: HASH,
          hash: HASH,
          sequence: 6436530,
          closed_at: "2026-12-25T13:45:09Z",
          protocol_version: 30,
          base_fee_in_stroops: 100,
          base_reserve_in_stroops: 5000000,
          max_tx_set_size: 200,
          operation_count: 37,
          successful_transaction_count: 36,
          failed_transaction_count: 5,
        },
      ],
    },
  }),
);

describe("getLatestLedger", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockClear();
  });

  it("returns the live latest ledger from Horizon", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const ledger = await getLatestLedger();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://horizon-testnet.stellar.org/ledgers?order=desc&limit=1",
    );
    expect(ledger).toMatchObject({
      network: "testnet",
      source: "horizon-testnet.stellar.org",
      exists: true,
      ledger: {
        sequence: 6436530,
        hash: HASH,
        closedAt: "2026-12-25T13:45:09Z",
        protocolVersion: 30,
        baseFeeStroops: 100,
        baseReserveStroops: 5000000,
        maxTxSetSize: 200,
        operationCount: 37,
        successfulTransactionCount: 36,
        failedTransactionCount: 5,
      },
      notes: [],
    });
  });

  it("reports a missing ledger record", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ _embedded: { records: [] } }));
    const ledger = await getLatestLedger();
    expect(ledger).toMatchObject({
      exists: false,
      ledger: null,
      notes: ["Horizon returned no ledger."],
    });
  });

  it("sets invalid fields to null and keeps valid numeric strings", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        _embedded: {
          records: [
            {
              sequence: "not-a-number",
              hash: 42,
              closed_at: 99,
              protocol_version: "30",
              base_fee_in_stroops: "",
              base_reserve_in_stroops: "bad",
              max_tx_set_size: true,
              operation_count: "12",
              successful_transaction_count: null,
              failed_transaction_count: "x",
            },
          ],
        },
      }),
    );
    const ledger = await getLatestLedger();
    expect(ledger).toMatchObject({
      exists: true,
      ledger: {
        sequence: null,
        hash: null,
        closedAt: null,
        protocolVersion: 30,
        baseFeeStroops: null,
        baseReserveStroops: null,
        maxTxSetSize: null,
        operationCount: 12,
        successfulTransactionCount: null,
        failedTransactionCount: null,
      },
      notes: [],
    });
  });
});
