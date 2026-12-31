import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDemoAgent: vi.fn(),
  passportFetch: vi.fn(async (_url: string, _options: Record<string, unknown>) => ({
    status: 200,
    ok: true,
    body: {},
    text: "",
    links: {},
  })),
}));

vi.mock("../lib/chain", () => ({
  getDemoAgent: mocks.getDemoAgent,
}));

vi.mock("@passport402/sdk/client", () => ({
  passportFetch: mocks.passportFetch,
  PassportTimeoutError: class PassportTimeoutError extends Error {},
}));

vi.mock("../lib/env", () => ({
  publicUrl: () => "http://localhost:3000",
}));

import { runDemoCall } from "../lib/demo-agent";

describe("demo run signer handoff", () => {
  beforeEach(() => {
    mocks.getDemoAgent.mockReset();
    mocks.passportFetch.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("passes the KMS account to passportFetch without a private key", async () => {
    const account = {
      address: `0x${"ab".repeat(20)}`,
      type: "local",
      source: "aws-kms",
      publicKey: "0x04",
    };
    mocks.getDemoAgent.mockResolvedValueOnce({
      address: account.address,
      mode: "kms",
      account,
    });

    await runDemoCall("http://localhost:3000", "asset-report");

    expect(mocks.passportFetch).toHaveBeenCalledTimes(1);
    const options = mocks.passportFetch.mock.calls[0]?.[1] ?? {};
    expect(options.account).toBe(account);
    expect(options).not.toHaveProperty("privateKey");
    expect(options.lzFeeWei).toBe("quote");
  });

  it("still passes the local private key when the agent uses fallback mode", async () => {
    const privateKey = `0x${"bb".repeat(32)}`;
    mocks.getDemoAgent.mockResolvedValueOnce({
      address: `0x${"aa".repeat(20)}`,
      mode: "private-key",
      privateKey,
    });

    await runDemoCall("http://localhost:3000", "asset-report");

    const options = mocks.passportFetch.mock.calls[0]?.[1] ?? {};
    expect(options.privateKey).toBe(privateKey);
    expect(options).not.toHaveProperty("account");
    expect(options.lzFeeWei).toBe("quote");
  });

  it("throws a clear error when no demo signer is configured", async () => {
    mocks.getDemoAgent.mockResolvedValueOnce(null);

    await expect(runDemoCall("http://localhost:3000", "asset-report")).rejects.toThrow(
      /DEMO_AGENT_KMS_KEY_ID or DEMO_AGENT_PRIVATE_KEY/,
    );
    expect(mocks.passportFetch).not.toHaveBeenCalled();
  });
});
