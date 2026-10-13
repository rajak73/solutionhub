import { describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { bindOrLock } from "@/lib/device-binding";
import { readAccess, recheckSessionIp, refreshSession } from "@/lib/session";
import { createUser, ctx } from "../helpers/fixtures";

async function loggedIn() {
  const u = await createUser();
  const r = await bindOrLock(u, ctx());
  if (!r.ok) throw new Error("bind failed");
  const get = (n: string) => r.cookies.find((c) => c.name === n)!.value;
  return { u, access: get("sdal_at"), refresh: get("sdal_rt") };
}

describe("refresh tokens (FR-41/42)", () => {
  it("rotates on every use; the new access token works", async () => {
    const { refresh } = await loggedIn();
    const r = await refreshSession(refresh, "10.1.1.1");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.tokens.refreshToken).toBeTruthy();
    expect(r.tokens.refreshToken).not.toBe(refresh);
    expect(await readAccess(r.tokens.accessToken)).toMatchObject({ uid: r.info.uid });
  });

  it("reusing a rotated token after the grace window revokes the session (theft)", async () => {
    const { u, refresh } = await loggedIn();
    const first = await refreshSession(refresh, "10.1.1.1");
    if (!first.ok) throw new Error("refresh failed");
    // within the grace window a racing request gets an access token, but no new refresh token
    const racing = await refreshSession(refresh, "10.1.1.1");
    expect(racing.ok && racing.tokens.refreshToken).toBe(null);
    await new Promise((r) => setTimeout(r, 1700)); // REFRESH_REUSE_GRACE_MS=1500 in tests
    expect(await refreshSession(refresh, "10.1.1.1")).toEqual({ ok: false, reason: "REUSE" });
    expect(await refreshSession(first.tokens.refreshToken!, "10.1.1.1")).toEqual({ ok: false, reason: "REUSE" });
    const { rows } = await pool.query("SELECT count(*) n FROM audit_log WHERE user_id = $1 AND event = 'REFRESH_REUSE'", [u.id]);
    expect(Number(rows[0].n)).toBe(1);
  });

  it("a LOCKED account can't refresh (FR-42)", async () => {
    const { u, refresh } = await loggedIn();
    await pool.query("UPDATE users SET status = 'LOCKED' WHERE id = $1", [u.id]);
    expect(await refreshSession(refresh, "10.1.1.1")).toEqual({ ok: false, reason: "LOCKED" });
  });

  it("a session whose device was reset can't refresh", async () => {
    const { u, refresh } = await loggedIn();
    await pool.query("DELETE FROM devices WHERE user_id = $1", [u.id]);
    expect(await refreshSession(refresh, "10.1.1.1")).toEqual({ ok: false, reason: "DEVICE_RESET" });
  });

  it("refresh runs the network check and ends the session from an anonymizing IP (FR-03)", async () => {
    const { refresh, access } = await loggedIn();
    expect(await refreshSession(refresh, "203.0.113.9")).toEqual({ ok: false, reason: "IP" });
    expect(await readAccess(access)).toBeNull();
  });

  it("FR-04: an authenticated request from a VPN ends the session (no lock)", async () => {
    const { u, access } = await loggedIn();
    const info = (await readAccess(access))!;
    expect(await recheckSessionIp(info, "10.9.9.9")).toBe(true);
    expect(await recheckSessionIp(info, "198.51.100.20")).toBe(false);
    expect(await readAccess(access)).toBeNull();
    expect((await pool.query("SELECT status FROM users WHERE id = $1", [u.id])).rows[0].status).toBe("ACTIVE");
  });
});
