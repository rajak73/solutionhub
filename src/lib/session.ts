import "server-only";
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { audit } from "./audit";
import { getClientIp } from "./client-ip";
import { db, type UserRole } from "./db";
import { sha256 } from "./device";
import { checkIp } from "./ip-intel";

const COOKIE_NAME = "session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // FR-41: 7 days
const IP_RECHECK_MS = 15 * 60 * 1000; // FR-04

/** Why a session ended. Shown to the user on the device that was logged out. */
export type EndReason = "REPLACED" | "LOCKED" | "BANNED" | "IP" | "DEVICE_RESET" | "LOGOUT";

export type SessionUser = {
  id: number;
  name: string;
  email: string;
  phone: string;
  role: UserRole;
};

export type SessionInfo = SessionUser & { sessionId: string; mfaAt: number | null; totpEnabled: boolean };

async function currentTokenHash() {
  const token = (await cookies()).get(COOKIE_NAME)?.value;
  return token ? sha256(token) : null;
}

/**
 * Inserts a session for a device and ends every older session of the user (FR-40).
 * Synchronous so it can run inside the login transaction; set the cookie afterwards.
 */
export function insertSession(userId: number, deviceId: number, ip: string): string {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  db.prepare(
    "UPDATE sessions SET revoked_at = ?, revoke_reason = 'REPLACED' WHERE user_id = ? AND revoked_at IS NULL",
  ).run(now, userId);
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
  db.prepare(
    `INSERT INTO sessions (id, user_id, device_id, ip, ip_checked_at, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(sha256(token), userId, deviceId, ip, now, now, now + SESSION_TTL_MS);
  return token;
}

export async function setSessionCookie(token: string) {
  (await cookies()).set(COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: new Date(Date.now() + SESSION_TTL_MS),
  });
}

/** FR-22: end every session of an account. */
export function revokeAllSessions(userId: number, reason: EndReason) {
  return db
    .prepare("UPDATE sessions SET revoked_at = ?, revoke_reason = ? WHERE user_id = ? AND revoked_at IS NULL")
    .run(Date.now(), reason, userId).changes;
}

type SessionRow = {
  id: string;
  user_id: number;
  device_id: number | null;
  ip: string;
  ip_checked_at: number;
  expires_at: number;
  revoked_at: number | null;
  revoke_reason: EndReason | null;
  mfa_at: number | null;
  name: string;
  email: string;
  phone: string;
  role: UserRole;
  status: string;
  totp_enabled: number;
  bound_device_id: number | null;
};

function loadSession(hash: string) {
  return db
    .prepare(
      `SELECT s.id, s.user_id, s.device_id, s.ip, s.ip_checked_at, s.expires_at, s.revoked_at,
              s.revoke_reason, s.mfa_at, u.name, u.email, u.phone, u.role, u.status, u.totp_enabled,
              d.id AS bound_device_id
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN devices d ON d.user_id = s.user_id
        WHERE s.id = ?`,
    )
    .get(hash) as SessionRow | undefined;
}

export type SessionStatus =
  | { session: SessionInfo; ended: null }
  // ended is set when this browser's session was ended by the system (not expired / never existed)
  | { session: null; ended: EndReason | null };

/**
 * Resolves the session on every request: checks revocation, account status (FR-42),
 * that the session still belongs to the bound device, and re-checks the IP at most
 * every 15 minutes (FR-04).
 */
export async function getSessionStatus(): Promise<SessionStatus> {
  const hash = await currentTokenHash();
  if (!hash) return { session: null, ended: null };
  await connection(); // the DB lookup and time checks below must run per request, never prerendered

  const row = loadSession(hash);
  const now = Date.now();
  if (!row || row.expires_at < now) return { session: null, ended: null };
  if (row.revoked_at !== null) {
    const shown = row.revoke_reason === "REPLACED" || row.revoke_reason === "LOGOUT" ? null : row.revoke_reason;
    return { session: null, ended: shown };
  }
  if (row.status !== "ACTIVE") {
    const reason: EndReason = row.status === "BANNED" ? "BANNED" : "LOCKED";
    db.prepare("UPDATE sessions SET revoked_at = ?, revoke_reason = ? WHERE id = ?").run(now, reason, row.id);
    return { session: null, ended: reason };
  }
  if (row.device_id === null || row.device_id !== row.bound_device_id) {
    db.prepare("UPDATE sessions SET revoked_at = ?, revoke_reason = 'DEVICE_RESET' WHERE id = ?").run(now, row.id);
    return { session: null, ended: "DEVICE_RESET" };
  }

  // FR-04: re-check the network every 15 minutes, or right away if the IP changed.
  const ip = await getClientIp();
  if (ip !== row.ip || now - row.ip_checked_at > IP_RECHECK_MS) {
    const verdict = await checkIp(ip);
    if (verdict.verdict === "BLOCK") {
      db.prepare("UPDATE sessions SET revoked_at = ?, revoke_reason = 'IP' WHERE id = ?").run(now, row.id);
      audit("SESSION_IP_REVOKED", { userId: row.user_id, ip, details: { reason: verdict.reason } });
      return { session: null, ended: "IP" };
    }
    db.prepare("UPDATE sessions SET ip = ?, ip_checked_at = ? WHERE id = ?").run(ip, now, row.id);
  }

  return {
    session: {
      id: row.user_id,
      name: row.name,
      email: row.email,
      phone: row.phone,
      role: row.role,
      sessionId: row.id,
      mfaAt: row.mfa_at,
      totpEnabled: row.totp_enabled === 1,
    },
    ended: null,
  };
}

export async function getCurrentUser(): Promise<SessionInfo | null> {
  return (await getSessionStatus()).session;
}

/** Logout: end this browser's session and drop the cookie. */
export async function endCurrentSession(reason: EndReason = "LOGOUT") {
  const hash = await currentTokenHash();
  if (hash) {
    db.prepare(
      "UPDATE sessions SET revoked_at = COALESCE(revoked_at, ?), revoke_reason = COALESCE(revoke_reason, ?) WHERE id = ?",
    ).run(Date.now(), reason, hash);
  }
  (await cookies()).delete(COOKIE_NAME);
}

/**
 * Lightweight check for the realtime channel: why (if at all) has this session ended?
 * Returns null while the session is still valid.
 */
export function sessionEndReason(hash: string): EndReason | "GONE" | null {
  const row = loadSession(hash);
  if (!row || row.expires_at < Date.now()) return "GONE";
  if (row.revoked_at !== null) return row.revoke_reason ?? "GONE";
  if (row.status === "LOCKED") return "LOCKED";
  if (row.status === "BANNED") return "BANNED";
  if (row.device_id !== row.bound_device_id) return "DEVICE_RESET";
  return null;
}

export function markSessionIpChecked(hash: string, ip: string) {
  db.prepare("UPDATE sessions SET ip = ?, ip_checked_at = ? WHERE id = ?").run(ip, Date.now(), hash);
}

export function revokeSessionForIp(hash: string, userId: number, ip: string, reason: string) {
  db.prepare("UPDATE sessions SET revoked_at = ?, revoke_reason = 'IP' WHERE id = ? AND revoked_at IS NULL").run(
    Date.now(),
    hash,
  );
  audit("SESSION_IP_REVOKED", { userId, ip, details: { reason } });
}

export function setSessionMfa(sessionId: string) {
  db.prepare("UPDATE sessions SET mfa_at = ? WHERE id = ?").run(Date.now(), sessionId);
}

export { COOKIE_NAME as SESSION_COOKIE };
