/** Planned maintenance switch: pause writes and timers, keep reads available. */
import { maintenanceModeEnabled } from "./env";

export function maintenanceResponse(): Response {
  return Response.json(
    {
      ok: false,
      maintenance: true,
      error: "Maintenance mode: writes and timers are paused. Reads stay available.",
    },
    {
      status: 503,
      headers: { "cache-control": "no-store", "retry-after": "30" },
    },
  );
}

export function maintenanceGuard(): Response | null {
  return maintenanceModeEnabled() ? maintenanceResponse() : null;
}
