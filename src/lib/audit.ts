import "server-only";
import { pool, type Queryable } from "./db";

// FR-51 events plus provisioning events (master prompt rule 11).
export type AuditEvent =
  | "BIND"
  | "LOGIN_OK"
  | "LOGIN_FAIL"
  | "IP_BLOCKED"
  | "SECOND_DEVICE"
  | "LOCK"
  | "BAN_SUGGESTED"
  | "UNLOCK"
  | "DEVICE_RESET"
  | "FINGERPRINT_DRIFT"
  | "FORCE_LOGOUT"
  | "ADMIN_ACTION"
  | "LOGOUT"
  | "RATE_LIMITED"
  | "CAPTCHA_FAILED"
  | "LOCKED_LOGIN_ATTEMPT"
  | "SESSION_IP_REVOKED"
  | "REFRESH_REUSE"
  | "UNLOCK_REQUEST"
  | "ADMIN_2FA"
  | "OTP_SENT"
  | "OTP_FAILED"
  | "ACCESS_REQUEST_SUBMITTED"
  | "ACCESS_REQUEST_APPROVED"
  | "ACCESS_REQUEST_REJECTED"
  | "ACCOUNT_CREATED"
  | "SETUP_LINK_SENT"
  | "PASSWORD_SET"
  | "PASSWORD_RESET_REQUESTED"
  | "PASSWORD_RESET"
  | "TASK_CREATED"
  | "TASK_REGENERATED"
  | "TASK_GENERATED"
  | "TASK_REVIEWED"
  | "TASK_FAILED"
  | "TASK_CANCELLED"
  | "TEMPLATE_CHANGED"
  | "LIMIT_CHANGED"
  | "AI_BUDGET_ALERT";

export async function audit(
  event: AuditEvent,
  opts: {
    userId?: number | null;
    actorId?: number | null;
    ip?: string;
    details?: Record<string, unknown>;
    client?: Queryable;
  } = {},
) {
  await (opts.client ?? pool).query(
    "INSERT INTO audit_log (user_id, actor_id, event, ip, details) VALUES ($1, $2, $3, $4, $5)",
    [opts.userId ?? null, opts.actorId ?? null, event, opts.ip ?? "", JSON.stringify(opts.details ?? {})],
  );
}
