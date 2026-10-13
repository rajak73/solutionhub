import "server-only";
import { cookies } from "next/headers";
import type pg from "pg";
import { audit } from "./audit";
import { config } from "./config";
import { one, pool, tx, type UserRole } from "./db";
import { checkIp } from "./ip-intel";
import { publish, redis } from "./redis";
import { randomToken, sha256 } from "./tokens";

/**
 * FR-40..42 sessions.
 * - Access token: random, 15 minutes, lives only in Redis (`at:<hash>`). Checked on every request.
 * - Refresh token: random, 7 days, hash in Postgres `sessions`, rotated on every use, bound to the
 *   device. Reusing an old refresh token (theft) revokes the session.
 * - `sess:<id>` in Redis marks a live session; revoking deletes it, so every access token of that
 *   session dies at once, and a pub/sub message drives the realtime force_logout (FR-23).
 */

export const COOKIE = {
  access: "sdal_at",
  refresh: "sdal_rt",
  device: "device",
  ended: "sdal_ended",
} as const;

/** Why a session ended. Shown to the user on the device that was logged out (NFR-10). */
export type EndReason =
  | "REPLACED"
  | "LOCKED"
  | "BANNED"
  | "IP"
  | "DEVICE_RESET"
  | "LOGOUT"
  | "PASSWORD_RESET"
  | "REUSE"
  | "EXPIRED";

/** Reasons worth telling the user about on the device that was logged out. */
export const NOTICE_REASONS: EndReason[] = ["LOCKED", "BANNED", "IP", "DEVICE_RESET", "PASSWORD_RESET", "REUSE"];

export type AccessInfo = { sid: string; uid: number; did: number; name: string; email: string; role: UserRole };

export type IssuedTokens = { accessToken: string; refreshToken: string | null };


// ---------- creating sessions ----------

/**
 * Inside the login transaction: ends every older session of the user (FR-40) and inserts a new
 * one bound to the device. Call activateSession() and broadcastRevoked() after COMMIT.
 */
export async function insertSession(client: pg.PoolClient, userId: number, deviceId: number, ip: string) {
  const replaced = await client.query<{ id: string }>(
    "UPDATE sessions SET revoked_at = now(), revoke_reason = 'REPLACED' WHERE user_id = $1 AND revoked_at IS NULL RETURNING id",
    [userId],
  );
  const refreshToken = randomToken();
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO sessions (user_id, device_id, refresh_token_hash, ip, expires_at)
     VALUES ($1, $2, $3, $4, now() + $5 * interval '1 millisecond') RETURNING id`,
    [userId, deviceId, sha256(refreshToken), ip, config.refreshTtlMs],
  );
  return { sid: rows[0].id, refreshToken, replaced: replaced.rows.map((r) => r.id) };
}

/** After COMMIT: publish the session to Redis and mint its first access token. */
export async function activateSession(info: AccessInfo, refreshToken: string | null, ip: string): Promise<IssuedTokens> {
  const accessToken = randomToken();
  await redis
    .multi()
    .set(`at:${sha256(accessToken)}`, JSON.stringify(info), "PX", config.accessTtlMs)
    .set(`sess:${info.sid}`, "1", "PX", config.refreshTtlMs)
    .set(`ipchk:${info.sid}`, ip, "PX", config.ipRecheckMs)
    .exec();
  return { accessToken, refreshToken };
}

// ---------- revoking ----------

/** Inside a transaction: marks every live session of the user revoked. Returns their ids. */
export async function revokeUserSessions(client: pg.PoolClient | pg.Pool, userId: number, reason: EndReason) {
  const { rows } = await client.query<{ id: string }>(
    "UPDATE sessions SET revoked_at = now(), revoke_reason = $2 WHERE user_id = $1 AND revoked_at IS NULL RETURNING id",
    [userId, reason],
  );
  return rows.map((r) => r.id);
}

/** After COMMIT: kill the sessions' access tokens everywhere and push force_logout (FR-23). */
export async function broadcastRevoked(sessionIds: string[], reason: EndReason) {
  if (!sessionIds.length) return;
  await redis.del(...sessionIds.map((id) => `sess:${id}`));
  await Promise.all(sessionIds.map((id) => publish(`revoke:${id}`, reason)));
}

/** Revoke all sessions of a user outside any other transaction. */
export async function revokeAllNow(userId: number, reason: EndReason) {
  const ids = await revokeUserSessions(pool, userId, reason);
  await broadcastRevoked(ids, reason);
  return ids;
}

export async function revokeSession(sid: string, reason: EndReason) {
  await pool.query(
    "UPDATE sessions SET revoked_at = now(), revoke_reason = $2 WHERE id = $1 AND revoked_at IS NULL",
    [sid, reason],
  );
  await broadcastRevoked([sid], reason);
}

// ---------- reading ----------

/** Resolves an access token (Redis only: no database hit per request). */
export async function readAccess(accessToken: string | undefined): Promise<AccessInfo | null> {
  if (!accessToken) return null;
  const raw = await redis.get(`at:${sha256(accessToken)}`);
  if (!raw) return null;
  const info = JSON.parse(raw) as AccessInfo;
  return (await redis.exists(`sess:${info.sid}`)) ? info : null;
}

/** Why a session ended (for the realtime channel's fallback check). */
export async function sessionEndReason(sid: string): Promise<EndReason | null> {
  if (await redis.exists(`sess:${sid}`)) return null;
  const row = await one<{ revoke_reason: EndReason | null }>("SELECT revoke_reason FROM sessions WHERE id = $1", [sid]);
  return row?.revoke_reason ?? "EXPIRED";
}

// ---------- refresh (FR-41/42) ----------

export type RefreshResult =
  | { ok: true; tokens: IssuedTokens; info: AccessInfo }
  | { ok: false; reason: EndReason | null };

type SessionJoin = {
  id: string;
  user_id: number;
  device_id: number | null;
  revoked_at: Date | null;
  revoke_reason: EndReason | null;
  expired: boolean;
  status: string;
  full_name: string;
  email: string;
  role: UserRole;
  bound_device_id: number | null;
};

const SESSION_JOIN = `
  SELECT s.id, s.user_id, s.device_id, s.revoked_at, s.revoke_reason, s.expires_at < now() AS expired,
         u.status, u.full_name, u.email, u.role, d.id AS bound_device_id
    FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN devices d ON d.user_id = s.user_id`;

/**
 * Rotates a refresh token. Runs the network check first (FR-03), re-checks account status
 * (FR-42) and that the session still belongs to the bound device.
 */
export async function refreshSession(refreshToken: string, ip: string): Promise<RefreshResult> {
  const hash = sha256(refreshToken);

  const verdict = await checkIp(ip);
  if (verdict.verdict === "BLOCK") {
    const s = await one<{ id: string; user_id: number }>(
      "SELECT id, user_id FROM sessions WHERE refresh_token_hash = $1 AND revoked_at IS NULL",
      [hash],
    );
    if (s) {
      await revokeSession(s.id, "IP");
      await audit("SESSION_IP_REVOKED", { userId: s.user_id, ip, details: { reason: verdict.reason, via: "refresh" } });
    } else {
      await audit("IP_BLOCKED", { ip, details: { reason: verdict.reason, endpoint: "refresh" } });
    }
    return { ok: false, reason: "IP" };
  }

  type Outcome =
    | { kind: "rotate"; info: AccessInfo; refreshToken: string }
    | { kind: "grace"; info: AccessInfo }
    | { kind: "fail"; reason: EndReason | null; revoked?: string[] };

  const outcome = await tx(async (client): Promise<Outcome> => {
    const row = (await client.query<SessionJoin>(`${SESSION_JOIN} WHERE s.refresh_token_hash = $1 FOR UPDATE OF s`, [hash]))
      .rows[0];

    if (!row) {
      // Not the current token. Was it a previous one?
      const prev = (
        await client.query<SessionJoin & { recently_rotated: boolean }>(
          `SELECT s.id, s.user_id, s.device_id, s.revoked_at, s.revoke_reason, s.expires_at < now() AS expired,
                  s.last_refreshed_at > now() - $2 * interval '1 millisecond' AS recently_rotated,
                  u.status, u.full_name, u.email, u.role, d.id AS bound_device_id
             FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN devices d ON d.user_id = s.user_id
            WHERE s.prev_refresh_hash = $1 FOR UPDATE OF s`,
          [hash, config.refreshGraceMs],
        )
      ).rows[0];
      if (!prev) return { kind: "fail", reason: null };
      if (prev.revoked_at) return { kind: "fail", reason: prev.revoke_reason };
      if (prev.recently_rotated && prev.status === "ACTIVE" && prev.device_id === prev.bound_device_id) {
        // Two requests raced with the same token: give this one an access token, no new refresh token.
        return { kind: "grace", info: toInfo(prev) };
      }
      await client.query("UPDATE sessions SET revoked_at = now(), revoke_reason = 'REUSE' WHERE id = $1", [prev.id]);
      await audit("REFRESH_REUSE", { userId: prev.user_id, ip, client, details: { sessionId: prev.id } });
      return { kind: "fail", reason: "REUSE", revoked: [prev.id] };
    }

    if (row.revoked_at) return { kind: "fail", reason: row.revoke_reason };
    if (row.expired) return { kind: "fail", reason: "EXPIRED" };
    if (row.status !== "ACTIVE") {
      const reason: EndReason = row.status === "BANNED" ? "BANNED" : "LOCKED";
      await client.query("UPDATE sessions SET revoked_at = now(), revoke_reason = $2 WHERE id = $1", [row.id, reason]);
      return { kind: "fail", reason, revoked: [row.id] };
    }
    if (row.device_id === null || row.device_id !== row.bound_device_id) {
      await client.query("UPDATE sessions SET revoked_at = now(), revoke_reason = 'DEVICE_RESET' WHERE id = $1", [row.id]);
      return { kind: "fail", reason: "DEVICE_RESET", revoked: [row.id] };
    }

    const next = randomToken();
    await client.query(
      `UPDATE sessions SET refresh_token_hash = $2, prev_refresh_hash = $3, last_refreshed_at = now(), ip = $4,
              expires_at = now() + $5 * interval '1 millisecond' WHERE id = $1`,
      [row.id, sha256(next), hash, ip, config.refreshTtlMs],
    );
    return { kind: "rotate", info: toInfo(row), refreshToken: next };
  });

  if (outcome.kind === "fail") {
    if (outcome.revoked) await broadcastRevoked(outcome.revoked, outcome.reason ?? "EXPIRED");
    return { ok: false, reason: outcome.reason };
  }
  const tokens = await activateSession(outcome.info, outcome.kind === "rotate" ? outcome.refreshToken : null, ip);
  return { ok: true, tokens, info: outcome.info };
}

function toInfo(r: SessionJoin): AccessInfo {
  return { sid: r.id, uid: r.user_id, did: r.device_id!, name: r.full_name, email: r.email, role: r.role };
}

// ---------- FR-04: IP re-check on authenticated requests ----------

/** Returns false (and ends the session) if the IP turned anonymizing. Checks at most every 15 min per IP. */
export async function recheckSessionIp(info: AccessInfo, ip: string): Promise<boolean> {
  const last = await redis.get(`ipchk:${info.sid}`);
  if (last === ip) return true;
  const verdict = await checkIp(ip);
  if (verdict.verdict === "BLOCK") {
    await revokeSession(info.sid, "IP");
    await audit("SESSION_IP_REVOKED", { userId: info.uid, ip, details: { reason: verdict.reason } });
    return false;
  }
  await redis.set(`ipchk:${info.sid}`, ip, "PX", config.ipRecheckMs);
  return true;
}

// ---------- cookies ----------

export type CookieSpec = { name: string; value: string; maxAgeS: number; sameSite: "lax" | "strict"; httpOnly: boolean };

export function sessionCookies(tokens: IssuedTokens): CookieSpec[] {
  const out: CookieSpec[] = [
    { name: COOKIE.access, value: tokens.accessToken, maxAgeS: config.accessTtlMs / 1000, sameSite: "lax", httpOnly: true },
  ];
  if (tokens.refreshToken) {
    out.push({
      name: COOKIE.refresh,
      value: tokens.refreshToken,
      maxAgeS: config.refreshTtlMs / 1000,
      sameSite: "lax",
      httpOnly: true,
    });
  }
  return out;
}

export function cookieOptions(spec: CookieSpec) {
  return {
    httpOnly: spec.httpOnly,
    secure: config.isProd,
    sameSite: spec.sameSite,
    path: "/",
    maxAge: spec.maxAgeS,
  } as const;
}

/** In Route Handlers / Server Actions. */
export async function applyCookies(specs: CookieSpec[]) {
  const store = await cookies();
  for (const spec of specs) store.set(spec.name, spec.value, cookieOptions(spec));
}

export async function clearSessionCookies() {
  const store = await cookies();
  store.delete(COOKIE.access);
  store.delete(COOKIE.refresh);
}

// ---------- current user (Server Components) ----------

export type CurrentSession = AccessInfo & { mfaAt: Date | null; totpEnabled: boolean };

/** The signed-in user for this request, or null. The proxy has already refreshed tokens. */
export async function getCurrentSession(): Promise<CurrentSession | null> {
  const info = await readAccess((await cookies()).get(COOKIE.access)?.value);
  if (!info) return null;
  const row = await one<{ mfa_at: Date | null; totp_enabled: boolean }>(
    "SELECT s.mfa_at, u.totp_enabled FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1",
    [info.sid],
  );
  return { ...info, mfaAt: row?.mfa_at ?? null, totpEnabled: row?.totp_enabled ?? false };
}

/** The reason shown on a device whose session the system ended (cookie set by the proxy). */
export async function getEndedNotice(): Promise<EndReason | null> {
  const v = (await cookies()).get(COOKIE.ended)?.value as EndReason | undefined;
  return v && NOTICE_REASONS.includes(v) ? v : null;
}

export async function setSessionMfa(sid: string) {
  await pool.query("UPDATE sessions SET mfa_at = now() WHERE id = $1", [sid]);
}
