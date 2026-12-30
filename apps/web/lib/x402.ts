/** Server-only shared x402 facilitator pool for seller routes and health reads. */
import {
  createX402FacilitatorPool,
  type X402FacilitatorHealth,
  type X402FacilitatorPool,
} from "@passport402/sdk/x402";

declare global {
  var __passportX402FacilitatorPool: X402FacilitatorPool | undefined;
}

export function getX402FacilitatorPool(): X402FacilitatorPool {
  if (!globalThis.__passportX402FacilitatorPool) {
    globalThis.__passportX402FacilitatorPool = createX402FacilitatorPool();
  }
  return globalThis.__passportX402FacilitatorPool;
}

export interface X402FacilitatorHealthState {
  endpoints: X402FacilitatorHealth[];
}

/** Reads the shared pool state without calling any provider. Never returns credentials. */
export function readX402FacilitatorHealth(): X402FacilitatorHealthState {
  return { endpoints: getX402FacilitatorPool().status() };
}
