import { afterEach, describe, expect, it, vi } from "vitest";
import { maintenanceGuard, maintenanceResponse, maintenanceStatus } from "../lib/maintenance";

describe("maintenance mode switch", () => {
  afterEach(() => {
    vi.stubEnv("MAINTENANCE_MODE", "");
    maintenanceStatus(0);
    vi.unstubAllEnvs();
  });

  it("is off by default and returns no guard", () => {
    vi.stubEnv("MAINTENANCE_MODE", "");
    expect(maintenanceGuard()).toBeNull();
  });

  it("returns a 503 JSON response when enabled", async () => {
    vi.stubEnv("MAINTENANCE_MODE", "1");
    const guard = maintenanceGuard();
    expect(guard).not.toBeNull();
    expect(guard?.status).toBe(503);
    expect(guard?.headers.get("retry-after")).toBe("30");
    const body = (await guard?.json()) as { ok: boolean; maintenance: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.maintenance).toBe(true);
    expect(body.error).toContain("Maintenance mode");
    expect(maintenanceResponse().status).toBe(503);
  });

  it("tracks the start time and resets when maintenance turns off", () => {
    vi.stubEnv("MAINTENANCE_MODE", "1");
    const start = 1_800_000_000_000;
    expect(maintenanceStatus(start)).toEqual({ active: true, since: 1_800_000_000, ageSeconds: 0 });
    expect(maintenanceStatus(start + 2 * 3600 * 1000)).toEqual({
      active: true,
      since: 1_800_000_000,
      ageSeconds: 7200,
    });
    vi.stubEnv("MAINTENANCE_MODE", "");
    expect(maintenanceStatus(start + 3 * 3600 * 1000)).toEqual({ active: false, since: null, ageSeconds: null });
    vi.stubEnv("MAINTENANCE_MODE", "1");
    expect(maintenanceStatus(start + 4 * 3600 * 1000).since).toBe(1_800_000_000 + 4 * 3600);
  });
});
