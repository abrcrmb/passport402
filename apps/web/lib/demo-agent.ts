/** Server-side demo agent: runs passportFetch from the server with the demo key. */
import { passportFetch, PassportTimeoutError, type PassportFetchResult } from "@passport402/sdk/client";
import { getDemoAgent } from "./chain";
import { publicUrl } from "./env";

export const PREMIUM_PATH = "/api/premium/asset-report";

export async function runDemoCall(requestOrigin: string): Promise<PassportFetchResult> {
  const agent = getDemoAgent();
  if (!agent) throw new Error("DEMO_AGENT_PRIVATE_KEY is not set.");
  const base = publicUrl() || requestOrigin;
  return passportFetch(`${base}${PREMIUM_PATH}`, {
    privateKey: agent.privateKey,
    timeoutSeconds: 120,
    rpcUrl: process.env.ARBITRUM_RPC_URL,
  });
}

export { PassportTimeoutError };
