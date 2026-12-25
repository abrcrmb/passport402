/** Server-side demo agent: runs passportFetch from the server with the demo key. */
import { passportFetch, PassportTimeoutError, type PassportFetchResult } from "@passport402/sdk/client";
import { getDemoAgent } from "./chain";
import { publicUrl } from "./env";

export const DEMO_RESOURCES = {
  "asset-report": "/api/premium/asset-report",
  "account-summary": "/api/premium/account-summary",
  "latest-ledger": "/api/premium/latest-ledger",
} as const;

export type DemoResource = keyof typeof DEMO_RESOURCES;

export function isDemoResource(value: unknown): value is DemoResource {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(DEMO_RESOURCES, value);
}

export async function runDemoCall(
  requestOrigin: string,
  resource: DemoResource = "asset-report",
): Promise<PassportFetchResult> {
  const agent = getDemoAgent();
  if (!agent) throw new Error("DEMO_AGENT_PRIVATE_KEY is not set.");
  const base = publicUrl() || requestOrigin;
  return passportFetch(`${base}${DEMO_RESOURCES[resource]}`, {
    privateKey: agent.privateKey,
    timeoutSeconds: 120,
    rpcUrl: process.env.ARBITRUM_RPC_URL,
  });
}

export { PassportTimeoutError };
