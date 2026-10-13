import "server-only";
import { db } from "./db";
import { getSessionStatus, type SessionInfo } from "./session";

const MFA_VALID_MS = 12 * 60 * 60 * 1000; // admins re-enter their 2FA code every 12 hours
const ACTION_LIMIT_PER_MIN = 30; // NFR-03: admin actions are rate limited

export type AdminGate =
  | { state: "anonymous" }
  | { state: "forbidden" }
  | { state: "needs-setup"; admin: SessionInfo }
  | { state: "needs-mfa"; admin: SessionInfo }
  | { state: "ok"; admin: SessionInfo };

/** NFR-03: admin role plus a 2FA check in this session. */
export async function getAdminGate(): Promise<AdminGate> {
  const { session } = await getSessionStatus();
  if (!session) return { state: "anonymous" };
  if (session.role !== "ADMIN") return { state: "forbidden" };
  if (!session.totpEnabled) return { state: "needs-setup", admin: session };
  if (!session.mfaAt || Date.now() - session.mfaAt > MFA_VALID_MS) return { state: "needs-mfa", admin: session };
  return { state: "ok", admin: session };
}

/** For admin server actions: re-checks everything and enforces the action rate limit. */
export async function requireAdmin(): Promise<SessionInfo> {
  const gate = await getAdminGate();
  if (gate.state !== "ok") throw new Error("Not authorized");
  const key = `admin:${gate.admin.id}`;
  const now = Date.now();
  const recent = (
    db.prepare("SELECT COUNT(*) AS n FROM auth_failures WHERE key = ? AND created_at > ?").get(key, now - 60_000) as {
      n: number;
    }
  ).n;
  if (recent >= ACTION_LIMIT_PER_MIN) throw new Error("Too many admin actions. Wait a minute.");
  db.prepare("INSERT INTO auth_failures (key, created_at) VALUES (?, ?)").run(key, now);
  return gate.admin;
}
