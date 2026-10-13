import "server-only";
import { config } from "./config";
import { hit } from "./rate-limit";
import { ServiceError } from "./errors";
import { getCurrentSession, type CurrentSession } from "./session";

export type AdminGate =
  | { state: "anonymous" }
  | { state: "forbidden" }
  | { state: "needs-setup"; admin: CurrentSession }
  | { state: "needs-mfa"; admin: CurrentSession }
  | { state: "ok"; admin: CurrentSession };

/** NFR-03: admin role plus a 2FA check within this session. */
export async function getAdminGate(): Promise<AdminGate> {
  const s = await getCurrentSession();
  if (!s) return { state: "anonymous" };
  if (s.role !== "ADMIN") return { state: "forbidden" };
  if (!s.totpEnabled) return { state: "needs-setup", admin: s };
  if (!s.mfaAt || Date.now() - s.mfaAt.getTime() > config.admin.mfaValidMs) return { state: "needs-mfa", admin: s };
  return { state: "ok", admin: s };
}

/** For admin actions and admin API routes: full gate + rate limit on changes (NFR-03). */
export async function requireAdmin({ isAction = true } = {}): Promise<CurrentSession> {
  const gate = await getAdminGate();
  if (gate.state === "anonymous") throw new ServiceError(401, "UNAUTHENTICATED", "Log in first.");
  if (gate.state === "forbidden") throw new ServiceError(403, "FORBIDDEN", "Admins only.");
  if (gate.state !== "ok") throw new ServiceError(403, "MFA_REQUIRED", "Complete two-factor authentication first.");
  if (isAction && (await hit(`admin-actions:${gate.admin.uid}`, 60_000)) > config.admin.actionsPerMin) {
    throw new ServiceError(429, "RATE_LIMITED", "Too many admin actions. Wait a minute.");
  }
  return gate.admin;
}
