import { describe, expect, it } from "vitest";
import { login } from "@/lib/auth-service";
import { pool } from "@/lib/db";
import { bindOrLock } from "@/lib/device-binding";
import { MOCK_CAPTCHA_TOKEN } from "@/lib/captcha";
import { readAccess } from "@/lib/session";
import { PASSWORD, count, createUser, ctx, randomToken } from "../helpers/fixtures";

describe("BRD §8.3 bindOrLock", () => {
  it("step 7: binds the first device (FR-10, AC-01)", async () => {
    const u = await createUser();
    const r = await bindOrLock(u, ctx());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.bound).toBe(true);
    expect(await count("SELECT count(*) n FROM devices WHERE user_id = $1", [u.id])).toBe(1);
    expect(await count("SELECT count(*) n FROM audit_log WHERE user_id = $1 AND event = 'BIND'", [u.id])).toBe(1);
    // the stored hash is never the raw token (rule 10)
    const { rows } = await pool.query("SELECT token_hash FROM devices WHERE user_id = $1", [u.id]);
    expect(rows[0].token_hash).not.toBe(r.deviceToken);
    expect(r.cookies.map((c) => c.name).sort()).toEqual(["device", "sdal_at", "sdal_rt"]);
  });

  it("step 8: same device token logs in, no lock (AC-02); new login replaces the old session (FR-40)", async () => {
    const u = await createUser();
    const first = await bindOrLock(u, ctx());
    if (!first.ok) throw new Error("bind failed");
    const firstAccess = first.cookies.find((c) => c.name === "sdal_at")!.value;
    const again = await bindOrLock(u, ctx({ presentedToken: first.deviceToken }));
    expect(again.ok).toBe(true);
    expect(await count("SELECT count(*) n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL", [u.id])).toBe(1);
    expect(await readAccess(firstAccess)).toBeNull(); // older session is dead
  });

  it("FR-13: fingerprint drift is accepted but logged", async () => {
    const u = await createUser();
    const first = await bindOrLock(u, ctx());
    if (!first.ok) throw new Error("bind failed");
    const r = await bindOrLock(u, ctx({ presentedToken: first.deviceToken, fingerprint: "b".repeat(64) }));
    expect(r.ok).toBe(true);
    expect(await count("SELECT count(*) n FROM audit_log WHERE user_id = $1 AND event = 'FINGERPRINT_DRIFT'", [u.id])).toBe(1);
  });

  it("step 9: a different (or missing) token locks, revokes every session and emails the owner (FR-20/22/26)", async () => {
    const u = await createUser();
    const first = await bindOrLock(u, ctx());
    if (!first.ok) throw new Error("bind failed");
    const access = first.cookies.find((c) => c.name === "sdal_at")!.value;

    const r = await bindOrLock(u, ctx({ presentedToken: randomToken(), ip: "10.2.2.2", userAgent: "iPad Safari" }));
    expect(r).toEqual({ ok: false, reason: "LOCKED" });
    const { rows } = await pool.query("SELECT status, lock_reason FROM users WHERE id = $1", [u.id]);
    expect(rows[0]).toEqual({ status: "LOCKED", lock_reason: "SECOND_DEVICE" });
    expect(await count("SELECT count(*) n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL", [u.id])).toBe(0);
    expect(await readAccess(access)).toBeNull();
    const lock = (await pool.query("SELECT * FROM lock_events WHERE user_id = $1", [u.id])).rows[0];
    expect(lock).toMatchObject({ attempt_ip: "10.2.2.2", attempt_user_agent: "iPad Safari", bound_device_id: expect.any(Number) });
    expect(await count("SELECT count(*) n FROM email_outbox WHERE to_email = $1 AND kind = 'LOCK'", [u.email])).toBe(1);
    for (const e of ["SECOND_DEVICE", "LOCK", "FORCE_LOGOUT"]) {
      expect(await count("SELECT count(*) n FROM audit_log WHERE user_id = $1 AND event = $2", [u.id, e])).toBe(1);
    }

    // missing token also locks; already-locked accounts are refused without another lock event
    expect(await bindOrLock(u, ctx())).toEqual({ ok: false, reason: "LOCKED" });
    expect(await count("SELECT count(*) n FROM lock_events WHERE user_id = $1", [u.id])).toBe(1);
  });

  it("AC-12: two simultaneous first logins → exactly one bound device, the other locks", async () => {
    const u = await createUser();
    const results = await Promise.all([
      bindOrLock(u, ctx({ presentedToken: randomToken() })),
      bindOrLock(u, ctx({ presentedToken: randomToken() })),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toHaveLength(1);
    expect(await count("SELECT count(*) n FROM devices WHERE user_id = $1", [u.id])).toBe(1);
  });
});

describe("login service (§8.3 steps 3–5, FR-21, FR-50)", () => {
  const login$ = (email: string, password: string, extra: Partial<Parameters<typeof login>[0]> = {}) =>
    login({ identifier: email, password, captchaToken: "", ctx: ctx(), ...extra });

  it("wrong password from any device never locks (FR-21, AC-06)", async () => {
    const u = await createUser();
    await bindOrLock(u, ctx());
    for (let i = 0; i < 4; i++) {
      const r = await login$(u.email, "wrong-password-1", { ctx: ctx({ ip: "10.3.3.3", presentedToken: randomToken() }) });
      expect(r.status).toBe(401);
    }
    expect((await pool.query("SELECT status FROM users WHERE id = $1", [u.id])).rows[0].status).toBe("ACTIVE");
  });

  it("FR-50: 5 account failures → CAPTCHA required; 10 → temporary block", async () => {
    const u = await createUser();
    const c = ctx({ ip: "10.4.4.4" });
    for (let i = 0; i < 5; i++) await login$(u.email, "nope-nope-1", { ctx: c });
    const needCaptcha = await login$(u.email, PASSWORD, { ctx: c });
    expect(needCaptcha).toMatchObject({ status: 429, code: "CAPTCHA_REQUIRED" });
    const withCaptcha = await login$(u.email, PASSWORD, { ctx: c, captchaToken: MOCK_CAPTCHA_TOKEN });
    expect(withCaptcha.status).toBe(200); // success clears the account counter

    for (let i = 0; i < 10; i++) await login$(u.email, "nope-nope-1", { ctx: ctx({ ip: "10.4.4.5" }), captchaToken: MOCK_CAPTCHA_TOKEN });
    const blocked = await login$(u.email, PASSWORD, { ctx: ctx({ ip: "10.4.4.6" }), captchaToken: MOCK_CAPTCHA_TOKEN });
    expect(blocked).toMatchObject({ status: 429, code: "RATE_LIMITED" });
  });

  it("locked accounts are refused after a correct password (FR-24, AC-07)", async () => {
    const u = await createUser({ status: "LOCKED" });
    expect(await login$(u.email, PASSWORD)).toMatchObject({ status: 423, code: "ACCOUNT_LOCKED" });
    expect(await login$(u.email, "wrong-wrong-1")).toMatchObject({ status: 401 }); // doesn't reveal the lock
  });

  it("accounts that haven't set a password can't log in", async () => {
    const u = await createUser({ password: null });
    expect(await login$(u.email, "")).toMatchObject({ status: 401 });
  });

  it("username works as login ID (FR-70)", async () => {
    const u = await createUser();
    await pool.query("UPDATE users SET username = $2 WHERE id = $1", [u.id, `user${u.id}`]);
    expect((await login$(`USER${u.id}`, PASSWORD)).status).toBe(200);
  });
});
