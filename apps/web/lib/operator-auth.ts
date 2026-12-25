/**
 * Operator view auth. HTTP Basic with username `operator` and the server-only
 * OPERATOR_TOKEN env value. Fails closed when the token is missing.
 */
import { createHash, timingSafeEqual } from "node:crypto";

export const OPERATOR_USERNAME = "operator";
export const OPERATOR_REALM = 'Basic realm="Passport 402 operator", charset="UTF-8"';

export function operatorTokenConfigured(): boolean {
  return Boolean(process.env.OPERATOR_TOKEN);
}

function safeEqual(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

export function isOperatorAuthorized(headers: { get(name: string): string | null }): boolean {
  const token = process.env.OPERATOR_TOKEN;
  if (!token) return false;
  const header = headers.get("authorization");
  if (!header) return false;
  const match = /^Basic\s+(.+)$/i.exec(header.trim());
  if (!match) return false;
  let decoded: string;
  try {
    decoded = Buffer.from(match[1] as string, "base64").toString("utf8");
  } catch {
    return false;
  }
  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  const username = decoded.slice(0, separator);
  const password = decoded.slice(separator + 1);
  if (username !== OPERATOR_USERNAME) return false;
  return safeEqual(password, token);
}

/** 503 when the operator token is not configured, 401 with a Basic challenge otherwise. */
export function operatorAuthFailureResponse(): Response {
  if (!process.env.OPERATOR_TOKEN) {
    return new Response("Operator view is not configured.", {
      status: 503,
      headers: { "cache-control": "no-store" },
    });
  }
  return new Response("Operator authentication required.", {
    status: 401,
    headers: { "WWW-Authenticate": OPERATOR_REALM, "cache-control": "no-store" },
  });
}
