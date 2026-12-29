import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const kmsCreateAccount = vi.hoisted(() => vi.fn());
vi.mock("@passport402/sdk/kms", () => ({
  createKmsEvmAccount: kmsCreateAccount,
}));

import { getDemoAgent } from "../lib/chain";

const KEY_ID = "arn:aws:kms:us-east-1:111122223333:key/demo-agent-test";

describe("EVM demo agent signer resolution (mock KMS only)", () => {
  beforeEach(() => {
    kmsCreateAccount.mockReset();
    vi.stubEnv("DEMO_AGENT_KMS_KEY_ID", "");
    vi.stubEnv("DEMO_AGENT_PRIVATE_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the KMS account when both KMS and a local private key are set", async () => {
    const kmsAddress = `0x${"ab".repeat(20)}` as const;
    const account = {
      address: kmsAddress,
      type: "local",
      source: "aws-kms",
      publicKey: "0x04",
    };
    kmsCreateAccount.mockResolvedValueOnce(account);
    vi.stubEnv("DEMO_AGENT_KMS_KEY_ID", KEY_ID);
    vi.stubEnv("DEMO_AGENT_PRIVATE_KEY", `0x${"11".repeat(32)}`);

    const agent = await getDemoAgent();

    expect(kmsCreateAccount).toHaveBeenCalledWith({ keyId: KEY_ID });
    expect(agent).toMatchObject({ address: kmsAddress, mode: "kms", account });
    expect(agent?.privateKey).toBeUndefined();
  });

  it("does not fall back to the local private key when KMS setup fails", async () => {
    kmsCreateAccount.mockRejectedValueOnce(new Error("KMS AccessDenied"));
    vi.stubEnv("DEMO_AGENT_KMS_KEY_ID", KEY_ID);
    vi.stubEnv("DEMO_AGENT_PRIVATE_KEY", `0x${"11".repeat(32)}`);

    await expect(getDemoAgent()).rejects.toThrow("KMS AccessDenied");
  });

  it("falls back to the local private key when KMS is not set", async () => {
    vi.stubEnv("DEMO_AGENT_PRIVATE_KEY", `0x${"11".repeat(32)}`);

    const agent = await getDemoAgent();

    expect(kmsCreateAccount).not.toHaveBeenCalled();
    expect(agent?.mode).toBe("private-key");
    expect(agent?.account).toBeUndefined();
    expect(agent?.privateKey).toBe(`0x${"11".repeat(32)}`);
  });

  it("returns null when neither signer source is configured", async () => {
    expect(await getDemoAgent()).toBeNull();
    expect(kmsCreateAccount).not.toHaveBeenCalled();
  });
});
