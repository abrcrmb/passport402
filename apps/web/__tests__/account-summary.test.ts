import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ACCOUNT_KEY, getAccountSummary } from "../lib/horizon";

const ACCOUNT = "GD6VVZJ2KFQEAI742LSWMKBJCICBE2S4KJDJOHHDQUX2N5BBNQ2SJJ26";

const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
  Response.json({
    account_id: ACCOUNT,
    sequence: "123456789",
    subentry_count: 2,
    home_domain: "example.org",
    flags: {
      auth_required: true,
      auth_revocable: false,
      auth_immutable: true,
      auth_clawback_enabled: false,
    },
    thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 3 },
    signers: [
      { key: ACCOUNT, weight: 1, type: "ed25519_public_key" },
      { key: "GOTHER", weight: 2, type: "ed25519_public_key" },
    ],
    balances: [
      { asset_type: "native", balance: "25.0000000" },
      {
        asset_type: "credit_alphanum4",
        asset_code: "USDC",
        asset_issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
        balance: "12.5000000",
      },
    ],
  }),
);

describe("getAccountSummary", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockClear();
  });

  it("returns live Horizon account details for a valid account", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const summary = await getAccountSummary(ACCOUNT);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `https://horizon-testnet.stellar.org/accounts/${ACCOUNT}`,
    );
    expect(summary).toMatchObject({
      account: ACCOUNT,
      network: "testnet",
      source: "horizon-testnet.stellar.org",
      exists: true,
      sequence: "123456789",
      subentryCount: 2,
      homeDomain: "example.org",
      flags: {
        authRequired: true,
        authRevocable: false,
        authImmutable: true,
        authClawbackEnabled: false,
      },
      signers: {
        thresholdLow: 1,
        thresholdMedium: 2,
        thresholdHigh: 3,
        masterWeight: 1,
        count: 2,
      },
      notes: [],
    });
    expect(summary.balances).toEqual([
      { asset: "XLM", balance: "25.0000000" },
      {
        asset: "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
        balance: "12.5000000",
      },
    ]);
  });

  it("uses the USDC issuer when no account is given", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const summary = await getAccountSummary(null);
    expect(summary.account).toBe(DEFAULT_ACCOUNT_KEY);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(DEFAULT_ACCOUNT_KEY);
  });

  it("reports invalid account input without fetching", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const summary = await getAccountSummary("not-an-account");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ exists: false, account: "not-an-account" });
    expect(summary.notes[0]).toContain("Invalid account format");
  });

  it("reports a missing account as not found", async () => {
    vi.stubGlobal("fetch", async () => new Response("not found", { status: 404 }));
    const summary = await getAccountSummary(ACCOUNT);
    expect(summary).toMatchObject({ exists: false, account: ACCOUNT });
    expect(summary.notes[0]).toContain("not found");
  });
});
