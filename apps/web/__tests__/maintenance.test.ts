import { afterEach, describe, expect, it, vi } from "vitest";
import { maintenanceGuard, maintenanceResponse } from "../lib/maintenance";

describe("maintenance mode switch", () => {
  afterEach(() => {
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
});
