/** Planned maintenance switch: pause writes and timers, keep reads available. */
import { maintenanceModeEnabled } from "./env";

let maintenanceStartedAtMs: number | null = null;

export interface MaintenanceStatus {
  active: boolean;
  since: number | null;
  ageSeconds: number | null;
}

/** Report the active switch and when this process first saw it on. */
export function maintenanceStatus(nowMs: number = Date.now()): MaintenanceStatus {
  if (!maintenanceModeEnabled()) {
    maintenanceStartedAtMs = null;
    return { active: false, since: null, ageSeconds: null };
  }
  if (maintenanceStartedAtMs === null) maintenanceStartedAtMs = nowMs;
  return {
    active: true,
    since: Math.floor(maintenanceStartedAtMs / 1000),
    ageSeconds: Math.floor((nowMs - maintenanceStartedAtMs) / 1000),
  };
}

export function maintenanceResponse(): Response {
  const status = maintenanceStatus();
  return Response.json(
    {
      ok: false,
      maintenance: true,
      maintenanceSince: status.since,
      error: "Maintenance mode: writes and timers are paused. Reads stay available.",
    },
    {
      status: 503,
      headers: { "cache-control": "no-store", "retry-after": "30" },
    },
  );
}

export function maintenanceGuard(): Response | null {
  return maintenanceStatus().active ? maintenanceResponse() : null;
}
