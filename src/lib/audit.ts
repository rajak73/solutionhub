import "server-only";
import { db } from "./db";

// FR-51
export type AuditEvent =
  | "BIND"
  | "LOGIN_OK"
  | "LOGIN_FAIL"
  | "IP_BLOCKED"
  | "SECOND_DEVICE"
  | "LOCK"
  | "UNLOCK"
  | "DEVICE_RESET"
  | "FINGERPRINT_DRIFT"
  | "FORCE_LOGOUT"
  | "ADMIN_ACTION"
  | "SIGNUP"
  | "LOGOUT"
  | "RATE_LIMITED"
  | "LOCKED_LOGIN_ATTEMPT"
  | "SESSION_IP_REVOKED"
  | "UNLOCK_REQUEST"
  | "ADMIN_2FA";

export function audit(
  event: AuditEvent,
  opts: { userId?: number | null; actorId?: number | null; ip?: string; details?: Record<string, unknown> } = {},
) {
  db.prepare(
    "INSERT INTO audit_log (user_id, actor_id, event, ip, details, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(
    opts.userId ?? null,
    opts.actorId ?? null,
    event,
    opts.ip ?? "",
    JSON.stringify(opts.details ?? {}),
    Date.now(),
  );
}
