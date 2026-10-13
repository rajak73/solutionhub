import "server-only";
import { db } from "./db";

// FR-50: 5 failures per account and 20 per IP within 15 minutes, then a temporary block.
const WINDOW_MS = 15 * 60 * 1000;
const ACCOUNT_LIMIT = 5;
const IP_LIMIT = 20;

function count(key: string, since: number) {
  return (
    db.prepare("SELECT COUNT(*) AS n FROM auth_failures WHERE key = ? AND created_at > ?").get(key, since) as {
      n: number;
    }
  ).n;
}

/** Minutes until the caller may try again, or 0 if not limited. */
export function rateLimitWait(ip: string, userId: number | null): number {
  const now = Date.now();
  const since = now - WINDOW_MS;
  const keys: [string, number][] = [[`ip:${ip}`, IP_LIMIT]];
  if (userId !== null) keys.push([`acct:${userId}`, ACCOUNT_LIMIT]);

  let waitMs = 0;
  for (const [key, limit] of keys) {
    if (count(key, since) >= limit) {
      // The block lifts when the oldest failure in the window ages out.
      const oldest = db
        .prepare(
          "SELECT created_at FROM auth_failures WHERE key = ? AND created_at > ? ORDER BY created_at DESC LIMIT 1 OFFSET ?",
        )
        .get(key, since, limit - 1) as { created_at: number };
      waitMs = Math.max(waitMs, oldest.created_at + WINDOW_MS - now);
    }
  }
  return waitMs > 0 ? Math.max(1, Math.ceil(waitMs / 60000)) : 0;
}

export function recordFailure(ip: string, userId: number | null) {
  const now = Date.now();
  const insert = db.prepare("INSERT INTO auth_failures (key, created_at) VALUES (?, ?)");
  db.transaction(() => {
    insert.run(`ip:${ip}`, now);
    if (userId !== null) insert.run(`acct:${userId}`, now);
    db.prepare("DELETE FROM auth_failures WHERE created_at < ?").run(now - WINDOW_MS);
  })();
}

export function clearAccountFailures(userId: number) {
  db.prepare("DELETE FROM auth_failures WHERE key = ?").run(`acct:${userId}`);
}
