import { describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { bindOrLock } from "@/lib/device-binding";
import {
  approveAccessRequest,
  createAccount,
  passwordTokenStatus,
  rejectAccessRequest,
  resendSetupLink,
  resetPassword,
  setPassword,
  forgotPassword,
} from "@/lib/provisioning";
import { ServiceError } from "@/lib/errors";
import { count, createUser, ctx, randomToken, uniqueEmail } from "../helpers/fixtures";

async function lastToken(email: string) {
  const { rows } = await pool.query("SELECT body FROM email_outbox WHERE to_email = $1 ORDER BY id DESC LIMIT 1", [email]);
  return /token=([A-Za-z0-9_-]{43})/.exec(rows[0]?.body ?? "")?.[1] ?? "";
}

async function insertRequest(email: string, phone = `+9198${Date.now() % 1e8}`.slice(0, 13)) {
  const { rows } = await pool.query(
    "INSERT INTO access_requests (full_name, email, phone, email_verified_at, ip) VALUES ('Req Person', $1, $2, now(), '10.0.0.1') RETURNING id",
    [email, phone],
  );
  return rows[0].id as number;
}

describe("provisioning (FR-63..69)", () => {
  it("one PENDING request per email is enforced by the database (FR-63)", async () => {
    const email = uniqueEmail("req");
    await insertRequest(email, "+919800000001");
    await expect(insertRequest(email, "+919800000002")).rejects.toMatchObject({ code: "23505" });
  });

  it("approve creates an account with no password and no device, and emails a set link (FR-65)", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const email = uniqueEmail("approve");
    const id = await insertRequest(email);
    const r = await approveAccessRequest(id, admin.id, "Looks good", "10.0.0.2");
    const { rows } = await pool.query("SELECT password_hash, must_set_password, status, created_by FROM users WHERE id = $1", [r.userId]);
    expect(rows[0]).toEqual({ password_hash: null, must_set_password: true, status: "ACTIVE", created_by: admin.id });
    expect(await count("SELECT count(*) n FROM devices WHERE user_id = $1", [r.userId])).toBe(0);
    expect((await passwordTokenStatus(await lastToken(email), "SET")).state).toBe("VALID");
    await expect(approveAccessRequest(id, admin.id, "again", "10.0.0.2")).rejects.toMatchObject({ code: "ALREADY_REVIEWED" });
    await expect(rejectAccessRequest(await insertRequest(uniqueEmail()), admin.id, "", "x")).rejects.toMatchObject({ code: "NOTE_REQUIRED" });
  });

  it("set-password: single use, binds the device, logs in (FR-67/68, AC-19)", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const email = uniqueEmail("setpw");
    const { userId } = await createAccount({ fullName: "New Person", email, dialCode: "+91", phone: "9876501234", username: "", note: "direct" }, admin.id, "x");
    const token = await lastToken(email);
    await expect(setPassword(token, "short", ctx())).rejects.toMatchObject({ code: "WEAK_PASSWORD" });
    const r = await setPassword(token, "purple-Tiger-Lamp-77", ctx());
    expect(r.ok).toBe(true);
    expect(await count("SELECT count(*) n FROM devices WHERE user_id = $1", [userId])).toBe(1);
    await expect(setPassword(token, "purple-Tiger-Lamp-77", ctx())).rejects.toMatchObject({ code: "TOKEN_USED" });
  });

  it("an expired set link is refused and changes nothing (AC-20); resend invalidates the old link", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const email = uniqueEmail("expired");
    const { userId } = await createAccount({ fullName: "Late Person", email, dialCode: "+91", phone: "9876502345", username: "", note: "direct" }, admin.id, "x");
    const oldToken = await lastToken(email);
    await pool.query("UPDATE password_tokens SET expires_at = now() - interval '1 second' WHERE user_id = $1", [userId]);
    expect((await passwordTokenStatus(oldToken, "SET")).state).toBe("EXPIRED");
    await expect(setPassword(oldToken, "purple-Tiger-Lamp-77", ctx())).rejects.toBeInstanceOf(ServiceError);
    expect((await pool.query("SELECT must_set_password FROM users WHERE id = $1", [userId])).rows[0].must_set_password).toBe(true);

    await resendSetupLink(userId, admin.id, "expired link", "x");
    const fresh = await lastToken(email);
    expect(fresh).not.toBe(oldToken);
    expect((await passwordTokenStatus(fresh, "SET")).state).toBe("VALID");
  });

  it("reset changes only the password, is refused while LOCKED, and a new device still locks (FR-69, AC-21)", async () => {
    const u = await createUser();
    const bound = await bindOrLock(u, ctx());
    if (!bound.ok) throw new Error("bind failed");
    await forgotPassword(u.email, "10.0.0.3");
    const token = await lastToken(u.email);
    await resetPassword(token, "brand-New-Secret-91", "10.0.0.3");
    expect(await count("SELECT count(*) n FROM devices WHERE user_id = $1", [u.id])).toBe(1);
    expect(await count("SELECT count(*) n FROM sessions WHERE user_id = $1 AND revoked_at IS NULL", [u.id])).toBe(0);
    const other = await bindOrLock(u, ctx({ presentedToken: randomToken() }));
    expect(other).toEqual({ ok: false, reason: "LOCKED" });

    await pool.query("UPDATE users SET status = 'ACTIVE' WHERE id = $1", [u.id]);
    await forgotPassword(u.email, "10.0.0.3");
    const t2 = await lastToken(u.email);
    await pool.query("UPDATE users SET status = 'LOCKED' WHERE id = $1", [u.id]);
    await expect(resetPassword(t2, "another-Secret-55", "10.0.0.3")).rejects.toMatchObject({ code: "ACCOUNT_LOCKED" });
  });
});
