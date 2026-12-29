/**
 * Server-only resolver for the dedicated Stellar retry executor signer.
 *
 * STELLAR_RETRY_KMS_KEY_ID takes precedence and keeps the key inside AWS KMS.
 * STELLAR_RETRY_SECRET remains the local/testnet fallback. The secret is never
 * logged or returned.
 */
import { Keypair, type Transaction } from "@stellar/stellar-sdk";
import { createKmsStellarSigner } from "@passport402/sdk/kms";

export interface RetryExecutorSigner {
  readonly publicKey: string;
  readonly mode: "kms" | "secret";
  signTransaction(transaction: Transaction): Promise<void>;
}

export type RetryExecutorResolution =
  | { ok: true; signer: RetryExecutorSigner }
  | { ok: false; reason: "not_configured" | "invalid_key"; message: string };

export function retryExecutorKeySource(): "kms" | "secret" | null {
  if (process.env.STELLAR_RETRY_KMS_KEY_ID?.trim()) return "kms";
  if (process.env.STELLAR_RETRY_SECRET) return "secret";
  return null;
}

export function retryExecutorConfigured(): boolean {
  return retryExecutorKeySource() !== null;
}

function shortError(error: unknown): string {
  return (error instanceof Error ? error.message : String(error))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

export async function resolveRetryExecutorSigner(): Promise<RetryExecutorResolution> {
  const kmsKeyId = process.env.STELLAR_RETRY_KMS_KEY_ID?.trim();
  if (kmsKeyId) {
    try {
      const signer = await createKmsStellarSigner({ keyId: kmsKeyId });
      return {
        ok: true,
        signer: {
          publicKey: signer.publicKey,
          mode: "kms",
          signTransaction: (transaction) => signer.signTransaction(transaction),
        },
      };
    } catch (error) {
      return {
        ok: false,
        reason: "invalid_key",
        message: `STELLAR_RETRY_KMS_KEY_ID could not load the signer: ${shortError(error)}`,
      };
    }
  }

  const secret = process.env.STELLAR_RETRY_SECRET;
  if (!secret) {
    return {
      ok: false,
      reason: "not_configured",
      message: "Server retry is not configured. Set STELLAR_RETRY_KMS_KEY_ID or STELLAR_RETRY_SECRET.",
    };
  }
  try {
    const keypair = Keypair.fromSecret(secret);
    const publicKey = keypair.publicKey();
    return {
      ok: true,
      signer: {
        publicKey,
        mode: "secret",
        async signTransaction(transaction) {
          transaction.sign(keypair);
        },
      },
    };
  } catch {
    return {
      ok: false,
      reason: "invalid_key",
      message: "STELLAR_RETRY_SECRET is not a valid Stellar secret key.",
    };
  }
}
