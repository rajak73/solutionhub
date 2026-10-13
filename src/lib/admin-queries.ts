import "server-only";
import { config } from "./config";
import { one, query } from "./db";
import { redis } from "./redis";

export type AccessRequestRow = {
  id: number;
  full_name: string;
  email: string;
  phone: string;
  organisation: string;
  reason: string;
  email_verified_at: Date;
  phone_verified_at: Date | null;
  ip: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  reviewed_at: Date | null;
  note: string | null;
  reviewer: string | null;
  created_at: Date;
};

export function listAccessRequests(status: "PENDING" | "REVIEWED" = "PENDING", limit = 100) {
  return query<AccessRequestRow>(
    `SELECT r.*, a.email AS reviewer FROM access_requests r LEFT JOIN users a ON a.id = r.reviewed_by
      WHERE ${status === "PENDING" ? "r.status = 'PENDING'" : "r.status <> 'PENDING'"}
      ORDER BY ${status === "PENDING" ? "r.created_at" : "r.reviewed_at"} DESC LIMIT $1`,
    [limit],
  );
}

export type LockRow = {
  id: number;
  user_id: number;
  full_name: string;
  email: string;
  phone: string;
  status: string;
  reason: string;
  created_at: Date;
  bound_user_agent: string | null;
  bound_fingerprint_hash: string | null;
  bound_ip: string | null;
  attempt_user_agent: string;
  attempt_fingerprint_hash: string;
  attempt_ip: string;
  attempt_geo: string;
  resolution: string | null;
  resolved_at: Date | null;
  note: string | null;
  resolver: string | null;
  lock_count: number;
};

const LOCK_SELECT = `SELECT l.*, u.full_name, u.email, u.phone, u.status, r.email AS resolver,
       (SELECT count(*)::int FROM lock_events x WHERE x.user_id = l.user_id) AS lock_count
  FROM lock_events l JOIN users u ON u.id = l.user_id LEFT JOIN users r ON r.id = l.resolved_by`;

export function listLocks(open: boolean, limit = 100) {
  return query<LockRow>(
    `${LOCK_SELECT} WHERE l.resolved_at IS ${open ? "" : "NOT "}NULL ORDER BY ${open ? "l.created_at" : "l.resolved_at"} DESC LIMIT $1`,
    [limit],
  );
}

export function listUnlockRequests() {
  return query<{ user_id: number; message: string; created_at: Date }>(
    "SELECT user_id, message, created_at FROM unlock_requests ORDER BY created_at DESC",
  );
}

export type UserListRow = {
  id: number;
  full_name: string;
  email: string;
  username: string | null;
  phone: string;
  status: string;
  role: string;
  must_set_password: boolean;
  created_at: Date;
  device_ua: string | null;
  bound_at: Date | null;
  last_seen_at: Date | null;
  setup_link_expires: Date | null;
};

export function listUsers(q: string, limit = 50) {
  const like = `%${q.trim().toLowerCase()}%`;
  return query<UserListRow>(
    `SELECT u.id, u.full_name, u.email, u.username, u.phone, u.status, u.role, u.must_set_password, u.created_at,
            d.user_agent AS device_ua, d.bound_at, d.last_seen_at,
            (SELECT max(expires_at) FROM password_tokens t WHERE t.user_id = u.id AND t.purpose = 'SET' AND t.used_at IS NULL) AS setup_link_expires
       FROM users u LEFT JOIN devices d ON d.user_id = u.id
      WHERE lower(u.email) LIKE $1 OR u.phone LIKE $1 OR lower(u.full_name) LIKE $1 OR coalesce(u.username, '') LIKE $1
      ORDER BY u.created_at DESC LIMIT $2`,
    [like, limit],
  );
}

export function listIpRules() {
  return query<{ id: number; cidr: string; type: string; note: string; created_at: Date; creator: string | null }>(
    "SELECT r.id, r.cidr::text, r.type, r.note, r.created_at, u.email AS creator FROM ip_rules r LEFT JOIN users u ON u.id = r.created_by ORDER BY r.created_at DESC",
  );
}

export type AuditRow = {
  id: number;
  created_at: Date;
  event: string;
  ip: string;
  details: Record<string, unknown>;
  user_id: number | null;
  actor_id: number | null;
  user_email: string | null;
  actor_email: string | null;
};

export function listAudit(filter: { userId?: number; event?: string }, limit = 200) {
  const where: string[] = [];
  const args: unknown[] = [];
  if (filter.userId) where.push(`a.user_id = $${args.push(filter.userId)}`);
  if (filter.event) where.push(`a.event = $${args.push(filter.event)}`);
  args.push(limit);
  return query<AuditRow>(
    `SELECT a.*, u.email AS user_email, act.email AS actor_email
       FROM audit_log a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN users act ON act.id = a.actor_id
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY a.id DESC LIMIT $${args.length}`,
    args,
  );
}

export async function auditEvents() {
  return (await query<{ event: string }>("SELECT DISTINCT event FROM audit_log ORDER BY event")).map((r) => r.event);
}

export function listOutbox(limit = 50) {
  return query<{
    id: number;
    to_email: string;
    subject: string;
    body: string | null;
    kind: string;
    driver: string;
    created_at: Date;
    sent_at: Date | null;
    error: string | null;
  }>("SELECT * FROM email_outbox ORDER BY id DESC LIMIT $1", [limit]);
}

// ---------- NFR-12 metrics ----------

type Counts = {
  logins: number;
  binds: number;
  locks: number;
  locks_prev_week: number;
  ip_blocks: number;
  login_fails: number;
  requests: number;
};

export async function overviewMetrics() {
  const counts = await one<Record<keyof Counts, string>>(
    `SELECT
       count(*) FILTER (WHERE event = 'LOGIN_OK' AND created_at > now() - interval '24 hours')  AS logins,
       count(*) FILTER (WHERE event = 'BIND' AND created_at > now() - interval '24 hours')      AS binds,
       count(*) FILTER (WHERE event = 'LOCK' AND created_at > now() - interval '24 hours')      AS locks,
       count(*) FILTER (WHERE event = 'LOCK' AND created_at BETWEEN now() - interval '8 days' AND now() - interval '24 hours') AS locks_prev_week,
       count(*) FILTER (WHERE event = 'IP_BLOCKED' AND created_at > now() - interval '24 hours') AS ip_blocks,
       count(*) FILTER (WHERE event = 'LOGIN_FAIL' AND created_at > now() - interval '24 hours') AS login_fails,
       count(*) FILTER (WHERE event = 'ACCESS_REQUEST_SUBMITTED' AND created_at > now() - interval '24 hours') AS requests
     FROM audit_log WHERE created_at > now() - interval '8 days'`,
  );
  const c = Object.fromEntries(Object.entries(counts ?? {}).map(([k, v]) => [k, Number(v)])) as Counts;
  const dailyAvg = c.locks_prev_week / 7;
  const queues = await one<{ pending_requests: number; ban_flagged: number; open_locks: number; users: number; locked: number; banned: number }>(
    `SELECT (SELECT count(*) FROM access_requests WHERE status = 'PENDING')::int AS pending_requests,
            (SELECT count(DISTINCT l.user_id) FROM lock_events l WHERE l.resolved_at IS NULL
               AND (SELECT count(*) FROM lock_events x WHERE x.user_id = l.user_id) >= $1)::int AS ban_flagged,
            (SELECT count(*) FROM lock_events WHERE resolved_at IS NULL)::int AS open_locks,
            count(*)::int AS users, count(*) FILTER (WHERE status = 'LOCKED')::int AS locked,
            count(*) FILTER (WHERE status = 'BANNED')::int AS banned FROM users`,
    [config.banFlagAfterLocks],
  );

  // Provider health (NFR-12): latency samples and errors in the last hour, from Redis.
  const latencies = (await redis.lrange("metrics:ip_latency", 0, 199)).map(Number).sort((a, b) => a - b);
  const p95 = latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] : null;
  const hourKey = new Date().toISOString().slice(0, 13);
  const providerErrors = Number((await redis.get(`metrics:ip_errors:${hourKey}`)) ?? 0);

  return {
    ...c,
    dailyAvg,
    // Alert when the last 24 h of locks exceed 3x the previous daily average.
    lockSpike: c.locks >= 3 && c.locks > 3 * dailyAvg,
    ...queues!,
    provider: { name: config.ip.provider, p95LatencyMs: p95, samples: latencies.length, errorsLastHour: providerErrors },
  };
}
