import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";

const kmsCreateSigner = vi.hoisted(() => vi.fn());
vi.mock("@passport402/sdk/kms", () => ({
  createKmsStellarSigner: kmsCreateSigner,
}));

import {
  resolveRetryExecutorSigner,
  retryExecutorConfigured,
  retryExecutorKeySource,
} from "../lib/retry-executor";

const KEY_ID = "arn:aws:kms:us-east-1:111122223333:key/retry-test";

describe("retry executor signer resolution (mock KMS only)", () => {
  beforeEach(() => {
    kmsCreateSigner.mockReset();
    vi.stubEnv("STELLAR_RETRY_SECRET", "");
    vi.stubEnv("STELLAR_RETRY_KMS_KEY_ID", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the KMS signer when both KMS and the local secret are set", async () => {
    const local = Keypair.random();
    const signKms = vi.fn(async () => {});
    const publicKey = Keypair.random().publicKey();
    kmsCreateSigner.mockResolvedValueOnce({
      publicKey,
      source: "aws-kms",
      signTransaction: signKms,
    });
    vi.stubEnv("STELLAR_RETRY_SECRET", local.secret());
    vi.stubEnv("STELLAR_RETRY_KMS_KEY_ID", KEY_ID);

    expect(retryExecutorConfigured()).toBe(true);
    expect(retryExecutorKeySource()).toBe("kms");
    const resolved = await resolveRetryExecutorSigner();
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.signer).toMatchObject({ publicKey, mode: "kms" });
    expect(kmsCreateSigner).toHaveBeenCalledWith({ keyId: KEY_ID });

    const tx = { sign: vi.fn() };
    await resolved.signer.signTransaction(tx as never);
    expect(signKms).toHaveBeenCalledWith(tx);
  });

  it("does not fall back to STELLAR_RETRY_SECRET when KMS setup fails", async () => {
    vi.stubEnv("STELLAR_RETRY_SECRET", Keypair.random().secret());
    vi.stubEnv("STELLAR_RETRY_KMS_KEY_ID", KEY_ID);
    kmsCreateSigner.mockRejectedValueOnce(new Error("KMS AccessDenied"));

    const resolved = await resolveRetryExecutorSigner();

    expect(resolved).toMatchObject({ ok: false, reason: "invalid_key" });
    if (!resolved.ok) {
      expect(resolved.message).toContain("STELLAR_RETRY_KMS_KEY_ID");
      expect(resolved.message).toContain("KMS AccessDenied");
    }
  });

  it("falls back to the local Stellar secret when KMS is not set", async () => {
    const keypair = Keypair.random();
    vi.stubEnv("STELLAR_RETRY_SECRET", keypair.secret());

    expect(retryExecutorKeySource()).toBe("secret");
    const resolved = await resolveRetryExecutorSigner();
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.signer).toMatchObject({ publicKey: keypair.publicKey(), mode: "secret" });
    expect(kmsCreateSigner).not.toHaveBeenCalled();

    const tx = { sign: vi.fn() };
    await resolved.signer.signTransaction(tx as never);
    expect(tx.sign).toHaveBeenCalledWith(keypair);
  });

  it("reports not configured only when both KMS and secret are missing", async () => {
    expect(retryExecutorConfigured()).toBe(false);
    expect(retryExecutorKeySource()).toBeNull();
    const resolved = await resolveRetryExecutorSigner();
    expect(resolved).toMatchObject({ ok: false, reason: "not_configured" });
    if (!resolved.ok) {
      expect(resolved.message).toContain("STELLAR_RETRY_KMS_KEY_ID");
      expect(resolved.message).toContain("STELLAR_RETRY_SECRET");
    }
    expect(kmsCreateSigner).not.toHaveBeenCalled();
  });

  it("reports configured when only the KMS key id is set", () => {
    vi.stubEnv("STELLAR_RETRY_KMS_KEY_ID", KEY_ID);
    expect(retryExecutorConfigured()).toBe(true);
    expect(retryExecutorKeySource()).toBe("kms");
  });
});
