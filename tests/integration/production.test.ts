import { spawn } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INTEGRATION_ENV } from "../setup/env";
import { BASE, Device, PASSWORD, bootstrapAdmin, db, provisionUser } from "../helpers/http";

let admin: Device;
beforeAll(async () => {
  admin = await bootstrapAdmin();
});
afterAll(async () => {
  await db.end();
});

describe("owner decision: locked users see why", () => {
  it("423 after a correct password carries reason, device type and time (no IP); a wrong password reveals nothing", async () => {
    const laptop = new Device();
    const u = await provisionUser(admin, laptop, "reason");
    const tablet = new Device("10.70.0.9", "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1", "1".repeat(64));
    const locked = await tablet.login(u.email, PASSWORD);
    expect(locked.status).toBe(423);
    expect(locked.json.lock).toMatchObject({ reason: "SECOND_DEVICE", device: "Safari on iPad" });
    expect(Date.parse(locked.json.lock.at)).toBeGreaterThan(Date.now() - 60_000);
    expect(locked.text).not.toContain("10.70.0.9");

    const again = await laptop.login(u.email, PASSWORD); // bound device, still locked (FR-24)
    expect(again.json.lock).toMatchObject({ reason: "SECOND_DEVICE" });
    const wrong = await new Device().login(u.email, "wrong-password-1");
    expect(wrong.status).toBe(401);
    expect(wrong.json.lock).toBeUndefined();
  });

  it("the admin queue counts locks per account for the ban flag", async () => {
    const r = await admin.get("/api/admin/locks?status=open");
    const locks = r.json.locks as { lock_count: number }[];
    expect(locks.length).toBeGreaterThan(0);
    expect(locks.every((l) => typeof l.lock_count === "number" && l.lock_count >= 1)).toBe(true);
  });
});

describe("operations", () => {
  it("GET /api/health reports Postgres and Redis", async () => {
    const res = await fetch(`${BASE}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, postgres: true, redis: true });
  });

  it("production refuses to start with dev-only providers", async () => {
    const child = spawn("node", ["server.mjs", "-p", "3208"], {
      env: { ...process.env, ...INTEGRATION_ENV, NODE_ENV: "production", SDAL_TEST_MODE: "", MAIL_DRIVER: "console", CAPTCHA_PROVIDER: "mock" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stderr.on("data", (d) => (out += d));
    const code = await new Promise((resolve) => child.on("exit", resolve));
    expect(code).toBe(1);
    expect(out).toMatch(/production settings are incomplete/);
    expect(out).toMatch(/MAIL_DRIVER=console/);
    expect(out).toMatch(/CAPTCHA_PROVIDER=mock/);
  });
});
