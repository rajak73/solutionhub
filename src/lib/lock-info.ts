import "server-only";
import { config } from "./config";
import { one } from "./db";
import { describeUserAgent } from "./ua";

/**
 * Owner decision: locked users see why (reason, device type, time). Never IPs or detection rules
 * (NFR-10). Only returned after a correct password, so it reveals nothing to someone who merely
 * knows the email.
 */
export type LockInfo = { reason: "SECOND_DEVICE" | "BANNED"; device?: string; at?: string };

export async function lockInfoFor(userId: number): Promise<LockInfo | undefined> {
  if (!config.showLockReason) return undefined;
  const row = await one<{ status: string; attempt_user_agent: string | null; created_at: Date | null }>(
    `SELECT u.status, l.attempt_user_agent, l.created_at
       FROM users u LEFT JOIN LATERAL (
         SELECT attempt_user_agent, created_at FROM lock_events WHERE user_id = u.id ORDER BY created_at DESC LIMIT 1
       ) l ON TRUE
      WHERE u.id = $1`,
    [userId],
  );
  if (!row) return undefined;
  if (row.status === "BANNED") return { reason: "BANNED" };
  return {
    reason: "SECOND_DEVICE",
    device: row.attempt_user_agent ? describeUserAgent(row.attempt_user_agent) : undefined,
    at: row.created_at?.toISOString(),
  };
}
