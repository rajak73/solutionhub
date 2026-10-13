import "server-only";
import { audit } from "./audit";
import { one, pool, tx, type UserRow } from "./db";
import { parseCidr } from "./ip-intel";
import { sendEmail } from "./mailer";
import { ServiceError } from "./errors";
import { hit } from "./rate-limit";
import { broadcastRevoked, revokeUserSessions, setSessionMfa } from "./session";
import { SITE_NAME } from "./site";
import { newTotpSecret, verifyTotp } from "./totp";
import { normalizeEmail, validateEmail } from "./validation";

function requireNote(note: string) {
  const n = note.trim();
  if (n.length < 3) throw new ServiceError(400, "NOTE_REQUIRED", "Add a short reason note (FR-32).");
  return n.slice(0, 500);
}

// ---------- locks (FR-30..32) ----------

export type Resolution = "UNLOCK" | "UNLOCK_RESET" | "KEEP" | "BAN";
export const RESOLUTIONS: Resolution[] = ["UNLOCK", "UNLOCK_RESET", "KEEP", "BAN"];

export async function resolveLock(lockId: number, action: Resolution, noteRaw: string, adminId: number, ip: string) {
  if (!RESOLUTIONS.includes(action)) throw new ServiceError(400, "BAD_ACTION", "Unknown action.");
  const note = requireNote(noteRaw);

  const { user, revoked } = await tx(async (client) => {
    const lock = (
      await client.query<{ id: number; user_id: number; resolved_at: Date | null }>(
        "SELECT id, user_id, resolved_at FROM lock_events WHERE id = $1 FOR UPDATE",
        [lockId],
      )
    ).rows[0];
    if (!lock) throw new ServiceError(404, "NOT_FOUND", "Lock not found.");
    if (lock.resolved_at) throw new ServiceError(409, "ALREADY_RESOLVED", "This lock was already resolved.");
    const user = (await client.query<UserRow>("SELECT * FROM users WHERE id = $1 FOR UPDATE", [lock.user_id])).rows[0];

    // Every open lock of the account is settled by this decision.
    await client.query(
      "UPDATE lock_events SET resolved_by = $2, resolved_at = now(), resolution = $3, note = $4 WHERE user_id = $1 AND resolved_at IS NULL",
      [user.id, adminId, action, note],
    );
    let revoked: string[] = [];
    if (action === "UNLOCK" || action === "UNLOCK_RESET") {
      await client.query("UPDATE users SET status = 'ACTIVE', locked_at = NULL, lock_reason = NULL WHERE id = $1", [user.id]);
      await audit("UNLOCK", { userId: user.id, actorId: adminId, ip, client, details: { resetDevice: action === "UNLOCK_RESET" } });
    }
    if (action === "UNLOCK_RESET") {
      await client.query("DELETE FROM devices WHERE user_id = $1", [user.id]);
      await audit("DEVICE_RESET", { userId: user.id, actorId: adminId, ip, client, details: { via: "unlock" } });
    }
    if (action === "BAN") {
      await client.query("UPDATE users SET status = 'BANNED' WHERE id = $1", [user.id]);
      revoked = await revokeUserSessions(client, user.id, "BANNED");
    }
    await client.query("DELETE FROM unlock_requests WHERE user_id = $1", [user.id]);
    await audit("ADMIN_ACTION", { userId: user.id, actorId: adminId, ip, client, details: { action, lockId, note } });
    return { user, revoked };
  });
  await broadcastRevoked(revoked, "BANNED");

  if (action === "UNLOCK" || action === "UNLOCK_RESET") {
    await sendEmail(
      user.email,
      `Your ${SITE_NAME} account is unlocked`,
      [
        `Hi ${user.full_name},`,
        "",
        "Your account has been unlocked by our team.",
        action === "UNLOCK_RESET"
          ? "Your registered device was also reset: the next browser you log in from becomes your only device."
          : "Log in again from your registered browser only. Logging in from another device will lock it again.",
      ].join("\n"),
      "UNLOCK",
    );
  }
  return { email: user.email, action };
}

// ---------- users (FR-33) ----------

export async function resetDevice(userId: number, noteRaw: string, adminId: number, ip: string) {
  const note = requireNote(noteRaw);
  const { email, removed, revoked } = await tx(async (client) => {
    const u = (await client.query<{ email: string }>("SELECT email FROM users WHERE id = $1 FOR UPDATE", [userId])).rows[0];
    if (!u) throw new ServiceError(404, "NOT_FOUND", "User not found.");
    const { rowCount } = await client.query("DELETE FROM devices WHERE user_id = $1", [userId]);
    const revoked = await revokeUserSessions(client, userId, "DEVICE_RESET"); // §10: current session revoked
    await audit("DEVICE_RESET", { userId, actorId: adminId, ip, client, details: { note } });
    await audit("ADMIN_ACTION", { userId, actorId: adminId, ip, client, details: { action: "RESET_DEVICE", note } });
    return { email: u.email, removed: rowCount ?? 0, revoked };
  });
  await broadcastRevoked(revoked, "DEVICE_RESET");
  return { email, removed };
}

export async function unlockUser(userId: number, noteRaw: string, adminId: number, ip: string) {
  const note = requireNote(noteRaw);
  return tx(async (client) => {
    const u = (await client.query<UserRow>("SELECT * FROM users WHERE id = $1 FOR UPDATE", [userId])).rows[0];
    if (!u) throw new ServiceError(404, "NOT_FOUND", "User not found.");
    if (u.status === "ACTIVE") throw new ServiceError(409, "ALREADY_ACTIVE", "Account is already active.");
    await client.query("UPDATE users SET status = 'ACTIVE', locked_at = NULL, lock_reason = NULL WHERE id = $1", [u.id]);
    await client.query(
      "UPDATE lock_events SET resolved_by = $2, resolved_at = now(), resolution = 'UNLOCK', note = $3 WHERE user_id = $1 AND resolved_at IS NULL",
      [u.id, adminId, note],
    );
    await audit("UNLOCK", { userId: u.id, actorId: adminId, ip, client, details: { from: u.status } });
    await audit("ADMIN_ACTION", { userId: u.id, actorId: adminId, ip, client, details: { action: "UNLOCK", note } });
    return { email: u.email };
  });
}

// ---------- IP rules (FR-35) ----------

export async function addIpRule(cidrRaw: string, type: string, noteRaw: string, adminId: number, ip: string) {
  const note = requireNote(noteRaw);
  const parsed = parseCidr(cidrRaw);
  if (!parsed) throw new ServiceError(400, "BAD_CIDR", "Enter a valid IP or CIDR range, e.g. 203.0.113.7 or 203.0.113.0/24.");
  if (type !== "BLOCK" && type !== "ALLOW") throw new ServiceError(400, "BAD_TYPE", "Choose block or allow.");
  const cidr = `${parsed.address}/${parsed.prefix}`;
  // Postgres normalises the network (e.g. 10.1.2.3/16 → 10.1.0.0/16).
  const { rows } = await pool.query<{ id: number; cidr: string }>(
    "INSERT INTO ip_rules (cidr, type, note, created_by) VALUES (set_masklen($1::inet, $2)::cidr, $3, $4, $5) RETURNING id, cidr::text",
    [parsed.address, parsed.prefix, type, note, adminId],
  );
  await audit("ADMIN_ACTION", { actorId: adminId, ip, details: { action: "IP_RULE_ADD", cidr: rows[0].cidr, type, note } });
  return { id: rows[0].id, cidr: rows[0].cidr, type, requested: cidr };
}

export async function removeIpRule(id: number, noteRaw: string, adminId: number, ip: string) {
  const note = requireNote(noteRaw);
  const { rows } = await pool.query<{ cidr: string; type: string }>(
    "DELETE FROM ip_rules WHERE id = $1 RETURNING cidr::text, type",
    [id],
  );
  if (!rows[0]) throw new ServiceError(404, "NOT_FOUND", "Rule not found.");
  await audit("ADMIN_ACTION", { actorId: adminId, ip, details: { action: "IP_RULE_REMOVE", ...rows[0], note } });
  return rows[0];
}

// ---------- 2FA (NFR-03) ----------

/** Returns the pending TOTP secret, creating it on first visit. */
export async function ensureTotpSecret(userId: number) {
  const secret = newTotpSecret();
  const row = await one<{ totp_secret: string }>(
    "UPDATE users SET totp_secret = COALESCE(totp_secret, $2) WHERE id = $1 RETURNING totp_secret",
    [userId, secret],
  );
  return row!.totp_secret;
}

export async function verifyAdminCode(
  admin: { uid: number; sid: string; totpEnabled: boolean },
  code: string,
  ip: string,
) {
  if ((await hit(`totp-fail:${admin.uid}`, 15 * 60_000)) > 10) {
    throw new ServiceError(429, "RATE_LIMITED", "Too many attempts. Try again later.");
  }
  const row = await one<{ totp_secret: string | null }>("SELECT totp_secret FROM users WHERE id = $1", [admin.uid]);
  if (!row?.totp_secret || !verifyTotp(row.totp_secret, code)) {
    throw new ServiceError(400, "BAD_CODE", "That code didn't match. Check your authenticator app and try again.");
  }
  if (!admin.totpEnabled) await pool.query("UPDATE users SET totp_enabled = TRUE WHERE id = $1", [admin.uid]);
  await setSessionMfa(admin.sid);
  await audit("ADMIN_2FA", { userId: admin.uid, actorId: admin.uid, ip, details: { enabled: !admin.totpEnabled } });
  return { ok: true };
}

// ---------- unlock requests (FR-34) ----------

export async function requestUnlock(emailRaw: string, messageRaw: string, ip: string) {
  const email = normalizeEmail(emailRaw);
  const message = messageRaw.trim().slice(0, 1000);
  if (validateEmail(email)) throw new ServiceError(400, "VALIDATION", "Enter a valid email address.", { email: "Enter a valid email address." });
  if (message.length < 10) {
    throw new ServiceError(400, "VALIDATION", "Tell us a little more (at least 10 characters).", { message: "Tell us a little more (at least 10 characters)." });
  }
  if ((await hit(`unlock-req:ip:${ip}`, 60 * 60_000)) > 5) {
    throw new ServiceError(429, "RATE_LIMITED", "Too many requests. Try again later.");
  }
  const user = await one<{ id: number; status: string }>("SELECT id, status FROM users WHERE email = $1", [email]);
  if (user?.status === "LOCKED") {
    await pool.query("INSERT INTO unlock_requests (user_id, message) VALUES ($1, $2)", [user.id, message]);
    await audit("UNLOCK_REQUEST", { userId: user.id, ip });
  }
  // Same answer either way, so the form can't reveal which accounts are locked.
  return { ok: true };
}

