import "server-only";
import { audit } from "./audit";
import { tx, type DeviceRow, type UserRole } from "./db";
import { deviceCookie, fingerprintHash, newDeviceToken } from "./device";
import { cachedGeo } from "./ip-intel";
import { sendEmail } from "./mailer";
import {
  activateSession,
  broadcastRevoked,
  insertSession,
  revokeUserSessions,
  sessionCookies,
  type CookieSpec,
} from "./session";
import { SITE_NAME } from "./site";
import { sha256 } from "./tokens";
import { config } from "./config";
import { describeUserAgent } from "./ua";

export type DeviceContext = {
  ip: string;
  userAgent: string;
  presentedToken: string | null; // cookie or IndexedDB copy
  fingerprint: unknown; // client SHA-256 hex
};

export type BindResult =
  | { ok: true; deviceToken: string; cookies: CookieSpec[]; bound: boolean }
  | { ok: false; reason: "LOCKED" | "BANNED" };

/**
 * BRD §8.3 steps 5–11, run after the network check and a correct password.
 * The user row is locked FOR UPDATE, so two simultaneous first logins are serialized:
 * exactly one binds, the other then sees a bound device and locks the account (AC-12).
 */
export async function bindOrLock(
  user: { id: number; email: string; full_name: string },
  ctx: DeviceContext,
): Promise<BindResult> {
  const fpHash = fingerprintHash(ctx.fingerprint);
  const userAgent = ctx.userAgent.slice(0, 400);
  const geo = await cachedGeo(ctx.ip);

  type Outcome =
    | { kind: "ok"; deviceToken: string; deviceId: number; sid: string; refreshToken: string; replaced: string[]; bound: boolean; name: string; role: UserRole }
    | { kind: "refused"; reason: "LOCKED" | "BANNED" }
    | { kind: "locked"; revoked: string[]; at: Date };

  const outcome = await tx(async (client): Promise<Outcome> => {
    // Step 6: row lock. Status is re-read under the lock (it may have changed since the password check).
    const u = (
      await client.query<{ status: string; full_name: string; role: UserRole }>(
        "SELECT status, full_name, role FROM users WHERE id = $1 FOR UPDATE",
        [user.id],
      )
    ).rows[0];
    if (u.status === "LOCKED" || u.status === "BANNED") return { kind: "refused", reason: u.status };

    const device = (await client.query<DeviceRow>("SELECT * FROM devices WHERE user_id = $1", [user.id])).rows[0];

    // Step 7: no bound device → this browser becomes it (FR-10).
    if (!device) {
      const token = ctx.presentedToken ?? newDeviceToken(); // reuse this browser's token if it has one
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO devices (user_id, token_hash, fingerprint_hash, user_agent, first_ip)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [user.id, sha256(token), fpHash, userAgent, ctx.ip],
      );
      await audit("BIND", { userId: user.id, ip: ctx.ip, client, details: { userAgent, geo } });
      const s = await insertSession(client, user.id, rows[0].id, ctx.ip);
      return { kind: "ok", deviceToken: token, deviceId: rows[0].id, ...s, bound: true, name: u.full_name, role: u.role };
    }

    // Step 8: token matches the bound device (FR-12). Fingerprint drift is accepted but logged (FR-13).
    if (ctx.presentedToken && sha256(ctx.presentedToken) === device.token_hash) {
      if (device.fingerprint_hash !== fpHash) {
        await audit("FINGERPRINT_DRIFT", { userId: user.id, ip: ctx.ip, client, details: { userAgent } });
      }
      await client.query(
        "UPDATE devices SET fingerprint_hash = $2, user_agent = $3, last_seen_at = now() WHERE id = $1",
        [device.id, fpHash, userAgent],
      );
      const s = await insertSession(client, user.id, device.id, ctx.ip);
      return { kind: "ok", deviceToken: ctx.presentedToken, deviceId: device.id, ...s, bound: false, name: u.full_name, role: u.role };
    }

    // Step 9: correct password from another device → lock (FR-20, FR-22, FR-25).
    await client.query(
      "UPDATE users SET status = 'LOCKED', locked_at = now(), lock_reason = 'SECOND_DEVICE' WHERE id = $1",
      [user.id],
    );
    const lastIp =
      (
        await client.query<{ ip: string }>(
          "SELECT ip FROM sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1",
          [user.id],
        )
      ).rows[0]?.ip ?? device.first_ip;
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO lock_events (user_id, bound_device_id, bound_user_agent, bound_fingerprint_hash, bound_ip,
         attempt_fingerprint_hash, attempt_user_agent, attempt_ip, attempt_geo)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [user.id, device.id, device.user_agent, device.fingerprint_hash, lastIp, fpHash, userAgent, ctx.ip, geo],
    );
    const revoked = await revokeUserSessions(client, user.id, "LOCKED");
    await audit("SECOND_DEVICE", {
      userId: user.id,
      ip: ctx.ip,
      client,
      details: { userAgent, geo, tokenPresented: !!ctx.presentedToken },
    });
    await audit("LOCK", { userId: user.id, ip: ctx.ip, client, details: { lockEventId: rows[0].id } });
    // Owner decision: flag for ban at the Nth lock. An admin still decides.
    const locks = Number(
      (await client.query<{ n: string }>("SELECT count(*) n FROM lock_events WHERE user_id = $1", [user.id])).rows[0].n,
    );
    if (locks >= config.banFlagAfterLocks) {
      await audit("BAN_SUGGESTED", { userId: user.id, ip: ctx.ip, client, details: { locks } });
    }
    if (revoked.length) {
      await audit("FORCE_LOGOUT", { userId: user.id, ip: ctx.ip, client, details: { sessions: revoked.length } });
    }
    return { kind: "locked", revoked, at: new Date() };
  });

  if (outcome.kind === "refused") return { ok: false, reason: outcome.reason };

  if (outcome.kind === "locked") {
    await broadcastRevoked(outcome.revoked, "LOCKED"); // force_logout within seconds (FR-23)
    await sendEmail(
      user.email,
      `Your ${SITE_NAME} account has been locked`,
      [
        `Hi ${user.full_name},`,
        "",
        `Someone logged in to your ${SITE_NAME} account from a device that isn't your registered device, ` +
          "so we locked the account and logged out every session to protect it.",
        "",
        ...(config.showLockReason
          ? ["", `What happened: a login from ${describeUserAgent(userAgent)} at ${outcome.at.toUTCString()}.`]
          : []),
        "",
        "Each account works on only one device. To get it unlocked, open the locked-account page on the website " +
          `and send an unlock request, or write to ${config.supportEmail}. An admin will review it.`,
      ].join("\n"),
      "LOCK",
    );
    return { ok: false, reason: "LOCKED" };
  }

  await broadcastRevoked(outcome.replaced, "REPLACED");
  const tokens = await activateSession(
    { sid: outcome.sid, uid: user.id, did: outcome.deviceId, name: outcome.name, email: user.email, role: outcome.role },
    outcome.refreshToken,
    ctx.ip,
  );
  return {
    ok: true,
    deviceToken: outcome.deviceToken,
    bound: outcome.bound,
    cookies: [...sessionCookies(tokens), deviceCookie(outcome.deviceToken)],
  };
}
