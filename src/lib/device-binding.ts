import "server-only";
import { headers } from "next/headers";
import { audit } from "./audit";
import { db, type DeviceRow, type UserRow } from "./db";
import { fingerprintHash, newDeviceToken, presentedDeviceToken, setDeviceCookie, sha256 } from "./device";
import { cachedGeo } from "./ip-intel";
import { sendEmail } from "./mailer";
import { insertSession, revokeAllSessions, setSessionCookie } from "./session";
import { SITE_NAME } from "./site";

export type BindResult =
  | { ok: true; deviceToken: string }
  | { ok: false; reason: "LOCKED" | "BANNED" };

/**
 * BRD 8.3 steps 5–11, run after the password (and network check) passed.
 * The device decision happens inside one IMMEDIATE transaction, which takes SQLite's
 * write lock: two simultaneous first logins can't both bind (AC-12).
 */
export async function bindOrLock(
  user: Pick<UserRow, "id" | "email" | "name">,
  ip: string,
  formDeviceToken: string,
  rawFingerprint: string,
): Promise<BindResult> {
  const presented = await presentedDeviceToken(formDeviceToken);
  const fpHash = fingerprintHash(rawFingerprint);
  const userAgent = ((await headers()).get("user-agent") ?? "").slice(0, 400);
  const geo = cachedGeo(ip);
  const now = Date.now();

  type Outcome =
    | { kind: "ok"; deviceToken: string; sessionToken: string }
    | { kind: "refused"; reason: "LOCKED" | "BANNED" }
    | { kind: "locked"; lockId: number; revoked: number };

  const outcome = db
    .transaction((): Outcome => {
      // Step 5, re-read inside the lock: status may have changed since the password check.
      const fresh = db.prepare("SELECT status FROM users WHERE id = ?").get(user.id) as { status: string };
      if (fresh.status === "LOCKED" || fresh.status === "BANNED") {
        return { kind: "refused", reason: fresh.status };
      }

      const device = db.prepare("SELECT * FROM devices WHERE user_id = ?").get(user.id) as DeviceRow | undefined;

      // Step 7: no bound device yet → this browser becomes it (FR-10).
      if (!device) {
        const token = presented ?? newDeviceToken(); // reuse this browser's token if it already has one
        const { lastInsertRowid } = db
          .prepare(
            `INSERT INTO devices (user_id, token_hash, fingerprint_hash, user_agent, first_ip, bound_at, last_seen_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(user.id, sha256(token), fpHash, userAgent, ip, now, now);
        audit("BIND", { userId: user.id, ip, details: { userAgent, geo } });
        return { kind: "ok", deviceToken: token, sessionToken: insertSession(user.id, Number(lastInsertRowid), ip) };
      }

      // Step 8: the token matches the bound device (FR-12). Fingerprint drift is allowed but logged (FR-13).
      if (presented && sha256(presented) === device.token_hash) {
        if (device.fingerprint_hash !== fpHash) {
          audit("FINGERPRINT_DRIFT", { userId: user.id, ip, details: { userAgent } });
        }
        db.prepare("UPDATE devices SET fingerprint_hash = ?, user_agent = ?, last_seen_at = ? WHERE id = ?").run(
          fpHash,
          userAgent,
          now,
          device.id,
        );
        return { kind: "ok", deviceToken: presented, sessionToken: insertSession(user.id, device.id, ip) };
      }

      // Step 9: correct password from a different device → lock (FR-20/22/25).
      db.prepare("UPDATE users SET status = 'LOCKED', locked_at = ?, lock_reason = 'SECOND_DEVICE' WHERE id = ?").run(
        now,
        user.id,
      );
      const lastIp = (
        db.prepare("SELECT ip FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1").get(user.id) as
          | { ip: string }
          | undefined
      )?.ip;
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO lock_events (user_id, bound_device_id, bound_user_agent, bound_fingerprint_hash, bound_ip,
             attempt_fingerprint_hash, attempt_user_agent, attempt_ip, attempt_geo, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          user.id,
          device.id,
          device.user_agent,
          device.fingerprint_hash,
          lastIp ?? device.first_ip,
          fpHash,
          userAgent,
          ip,
          geo,
          now,
        );
      const revoked = revokeAllSessions(user.id, "LOCKED");
      audit("SECOND_DEVICE", { userId: user.id, ip, details: { userAgent, geo, tokenPresented: !!presented } });
      audit("LOCK", { userId: user.id, ip, details: { lockEventId: Number(lastInsertRowid) } });
      if (revoked > 0) audit("FORCE_LOGOUT", { userId: user.id, ip, details: { sessions: revoked } });
      return { kind: "locked", lockId: Number(lastInsertRowid), revoked };
    })
    .immediate();

  if (outcome.kind === "refused") return { ok: false, reason: outcome.reason };

  if (outcome.kind === "locked") {
    sendEmail(
      user.email,
      `Your ${SITE_NAME} account has been locked`,
      [
        `Hi ${user.name},`,
        "",
        `Someone logged in to your ${SITE_NAME} account from a device that is not your registered device, ` +
          "so we locked the account and logged out every session to protect it.",
        "",
        "Each account can be used on only one device. If this was you, or you need to change your device, " +
          "request an unlock from the locked-account page or contact support. An admin will review it.",
      ].join("\n"),
    );
    return { ok: false, reason: "LOCKED" };
  }

  await setSessionCookie(outcome.sessionToken);
  await setDeviceCookie(outcome.deviceToken); // also restores it if only the IndexedDB copy survived
  return { ok: true, deviceToken: outcome.deviceToken };
}
