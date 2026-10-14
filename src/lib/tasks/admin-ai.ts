import "server-only";
import { toBudgetCurrency } from "../ai/pricing";
import { audit } from "../audit";
import { config } from "../config";
import { one, query, tx } from "../db";
import { ServiceError } from "../errors";
import { redis } from "../redis";
import { budgetStatus, globalLimits } from "./limits";
import { queueCounts } from "./queue";

function requireNote(note: string) {
  const n = note.trim();
  if (n.length < 3) throw new ServiceError(400, "NOTE_REQUIRED", "Add a short reason note (FR-32).");
  return n.slice(0, 500);
}

/** FR-89: spend and tokens by expert, model and day, plus failed calls. */
export async function aiUsage(days = 30) {
  const d = Math.min(Math.max(Math.trunc(days), 1), 366);
  const tz = config.ai.limitTimeZone;
  const [byDay, byExpert, byModel, failed, budget, limits, overrides, totals] = await Promise.all([
    query<{ day: string; calls: number; input_tokens: number; output_tokens: number; cost_usd: string; failed: number }>(
      `SELECT to_char(created_at AT TIME ZONE $2, 'YYYY-MM-DD') AS day, count(*)::int AS calls,
              sum(input_tokens)::int AS input_tokens, sum(output_tokens)::int AS output_tokens,
              sum(cost_estimate) AS cost_usd, count(*) FILTER (WHERE status <> 'OK')::int AS failed
         FROM ai_calls WHERE created_at > now() - $1 * interval '1 day' GROUP BY 1 ORDER BY 1 DESC`,
      [d, tz],
    ),
    query<{ user_id: number; email: string; full_name: string; calls: number; tasks: number; input_tokens: number; output_tokens: number; cost_usd: string }>(
      `SELECT c.user_id, u.email, u.full_name, count(*)::int AS calls, count(DISTINCT c.task_id)::int AS tasks,
              sum(c.input_tokens)::int AS input_tokens, sum(c.output_tokens)::int AS output_tokens, sum(c.cost_estimate) AS cost_usd
         FROM ai_calls c JOIN users u ON u.id = c.user_id
        WHERE c.created_at > now() - $1 * interval '1 day' GROUP BY 1, 2, 3 ORDER BY sum(c.cost_estimate) DESC LIMIT 200`,
      [d],
    ),
    query<{ model: string; purpose: string; calls: number; input_tokens: number; output_tokens: number; cost_usd: string; avg_latency_ms: number }>(
      `SELECT model, purpose, count(*)::int AS calls, sum(input_tokens)::int AS input_tokens, sum(output_tokens)::int AS output_tokens,
              sum(cost_estimate) AS cost_usd, avg(latency_ms)::int AS avg_latency_ms
         FROM ai_calls WHERE created_at > now() - $1 * interval '1 day' GROUP BY 1, 2 ORDER BY sum(cost_estimate) DESC`,
      [d],
    ),
    query<{ id: number; created_at: Date; email: string | null; model: string; purpose: string; status: string; error_code: string | null; attempt: number; task_id: string | null }>(
      `SELECT c.id, c.created_at, u.email, c.model, c.purpose, c.status, c.error_code, c.attempt, c.task_id
         FROM ai_calls c LEFT JOIN users u ON u.id = c.user_id
        WHERE c.status <> 'OK' ORDER BY c.id DESC LIMIT 50`,
    ),
    budgetStatus(),
    globalLimits(),
    query<{ user_id: number; email: string; daily_task_limit: number | null }>(
      `SELECT l.user_id, u.email, l.daily_task_limit FROM usage_limits l JOIN users u ON u.id = l.user_id
        WHERE l.scope = 'USER' ORDER BY u.email`,
    ),
    one<{ calls: number; cost_usd: string }>(
      "SELECT count(*)::int AS calls, COALESCE(sum(cost_estimate), 0) AS cost_usd FROM ai_calls WHERE created_at > now() - $1 * interval '1 day'",
      [d],
    ),
  ]);
  const money = (usd: string | number | null) => Math.round(toBudgetCurrency(Number(usd ?? 0)) * 100) / 100;
  return {
    days: d,
    currency: budget.currency,
    budget,
    limits,
    overrides,
    totals: { calls: totals?.calls ?? 0, cost: money(totals?.cost_usd ?? 0) },
    byDay: byDay.map((r) => ({ ...r, cost: money(r.cost_usd) })),
    byExpert: byExpert.map((r) => ({ ...r, cost: money(r.cost_usd) })),
    byModel: byModel.map((r) => ({ ...r, cost: money(r.cost_usd) })),
    failed,
  };
}

/** PUT /admin/usage-limits (FR-88). Global: daily default, monthly budget, currency. User: daily override. */
export async function setUsageLimits(
  input: {
    scope: string;
    userId?: number;
    dailyTaskLimit?: number | null;
    monthlyBudget?: number | null;
    currency?: string;
    note: string;
  },
  adminId: number,
  ip: string,
) {
  const note = requireNote(input.note);
  const intOrNull = (v: unknown, field: string) => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 10_000) throw new ServiceError(400, "VALIDATION", "Invalid value.", { [field]: "Whole number, 0–10,000." });
    return n;
  };
  return tx(async (client) => {
    if (input.scope === "GLOBAL") {
      const daily = intOrNull(input.dailyTaskLimit, "dailyTaskLimit");
      const budget = input.monthlyBudget === null || input.monthlyBudget === undefined ? null : Number(input.monthlyBudget);
      if (budget !== null && (!Number.isFinite(budget) || budget < 0 || budget > 10_000_000)) {
        throw new ServiceError(400, "VALIDATION", "Invalid value.", { monthlyBudget: "Enter an amount, 0 or more." });
      }
      const currency = input.currency ? input.currency.toUpperCase() : null;
      if (currency && currency !== "USD" && currency !== "INR") {
        throw new ServiceError(400, "VALIDATION", "Invalid value.", { currency: "USD or INR." });
      }
      const before = await globalLimits(client);
      await client.query(
        `INSERT INTO usage_limits (scope, daily_task_limit, monthly_budget, budget_currency, updated_by, updated_at)
         VALUES ('GLOBAL', $1, $2, $3, $4, now())
         ON CONFLICT (scope) WHERE scope = 'GLOBAL' DO UPDATE SET
           daily_task_limit = COALESCE(excluded.daily_task_limit, usage_limits.daily_task_limit),
           monthly_budget = COALESCE(excluded.monthly_budget, usage_limits.monthly_budget),
           budget_currency = COALESCE(excluded.budget_currency, usage_limits.budget_currency),
           -- a changed budget can trigger fresh 80% / 100% alerts this month
           alerted_80_month = CASE WHEN excluded.monthly_budget IS NOT NULL THEN NULL ELSE usage_limits.alerted_80_month END,
           alerted_100_month = CASE WHEN excluded.monthly_budget IS NOT NULL THEN NULL ELSE usage_limits.alerted_100_month END,
           updated_by = excluded.updated_by, updated_at = now()`,
        [daily, budget, currency, adminId],
      );
      const after = await globalLimits(client);
      await audit("LIMIT_CHANGED", { actorId: adminId, ip, client, details: { scope: "GLOBAL", before, after, note } });
      await audit("ADMIN_ACTION", { actorId: adminId, ip, client, details: { action: "SET_GLOBAL_LIMITS", note } });
      return { scope: "GLOBAL", ...after };
    }
    if (input.scope === "USER") {
      const userId = Number(input.userId);
      const user = await one<{ id: number; email: string }>("SELECT id, email FROM users WHERE id = $1", [userId], client);
      if (!user) throw new ServiceError(404, "NOT_FOUND", "User not found.");
      const daily = intOrNull(input.dailyTaskLimit, "dailyTaskLimit");
      if (daily === null) {
        await client.query("DELETE FROM usage_limits WHERE scope = 'USER' AND user_id = $1", [userId]); // back to the default
      } else {
        await client.query(
          `INSERT INTO usage_limits (scope, user_id, daily_task_limit, updated_by, updated_at) VALUES ('USER', $1, $2, $3, now())
           ON CONFLICT (user_id) WHERE scope = 'USER' DO UPDATE SET daily_task_limit = excluded.daily_task_limit,
             updated_by = excluded.updated_by, updated_at = now()`,
          [userId, daily, adminId],
        );
      }
      await audit("LIMIT_CHANGED", { userId, actorId: adminId, ip, client, details: { scope: "USER", dailyTaskLimit: daily, note } });
      await audit("ADMIN_ACTION", { userId, actorId: adminId, ip, client, details: { action: "SET_USER_LIMIT", dailyTaskLimit: daily, note } });
      return { scope: "USER", userId, email: user.email, dailyTaskLimit: daily };
    }
    throw new ServiceError(400, "VALIDATION", "scope must be GLOBAL or USER.");
  });
}

/** Worker liveness and queue depth for the admin overview. */
export async function workerHealth() {
  const [beat, counts] = await Promise.all([redis.get("worker:heartbeat"), queueCounts().catch(() => null)]);
  const lastSeenMs = beat ? Date.now() - Number(beat) : null;
  return { alive: lastSeenMs !== null && lastSeenMs < 60_000, lastSeenMs, counts };
}
