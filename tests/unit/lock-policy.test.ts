import { describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { bindOrLock } from "@/lib/device-binding";
import { lockInfoFor } from "@/lib/lock-info";
import { count, createUser, ctx, randomToken } from "../helpers/fixtures";

async function lockOnce(u: { id: number; email: string; full_name: string }, deviceToken: string) {
  const r = await bindOrLock(u, ctx({ presentedToken: randomToken(), userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Safari/604.1" }));
  expect(r.ok).toBe(false);
  await pool.query("UPDATE users SET status = 'ACTIVE' WHERE id = $1", [u.id]); // admin unlocks
  await pool.query("UPDATE lock_events SET resolved_at = now(), resolution = 'UNLOCK' WHERE user_id = $1 AND resolved_at IS NULL", [u.id]);
  void deviceToken;
}

describe("owner decisions: lock reason + ban flag", () => {
  it("lock info shows reason, device type and time, never the IP", async () => {
    const u = await createUser();
    const first = await bindOrLock(u, ctx());
    if (!first.ok) throw new Error("bind failed");
    await bindOrLock(u, ctx({ presentedToken: randomToken(), ip: "10.77.7.7", userAgent: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Version/18.0 Safari/604.1" }));
    const info = await lockInfoFor(u.id);
    expect(info).toMatchObject({ reason: "SECOND_DEVICE", device: "Safari on iPad" });
    expect(new Date(info!.at!).getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(JSON.stringify(info)).not.toContain("10.77.7.7");
    // the lock email carries the same details
    const { rows } = await pool.query("SELECT body FROM email_outbox WHERE to_email = $1 AND kind = 'LOCK'", [u.email]);
    expect(rows[0].body).toMatch(/Safari on iPad/);
    expect(rows[0].body).not.toContain("10.77.7.7");
  });

  it("banned accounts just say so", async () => {
    const u = await createUser({ status: "BANNED" });
    expect(await lockInfoFor(u.id)).toEqual({ reason: "BANNED" });
  });

  it("the 3rd lock flags the account for ban (BAN_SUGGESTED); earlier ones don't", async () => {
    const u = await createUser();
    const first = await bindOrLock(u, ctx());
    if (!first.ok) throw new Error("bind failed");
    await lockOnce(u, first.deviceToken);
    await lockOnce(u, first.deviceToken);
    expect(await count("SELECT count(*) n FROM audit_log WHERE user_id = $1 AND event = 'BAN_SUGGESTED'", [u.id])).toBe(0);
    await lockOnce(u, first.deviceToken);
    expect(await count("SELECT count(*) n FROM audit_log WHERE user_id = $1 AND event = 'BAN_SUGGESTED'", [u.id])).toBe(1);
    // still only a flag: the account is not banned
    expect((await pool.query("SELECT status FROM users WHERE id = $1", [u.id])).rows[0].status).not.toBe("BANNED");
  });
});
