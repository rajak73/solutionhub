import "server-only";
import type pg from "pg";
import { toBudgetCurrency } from "../ai/pricing";
import { audit } from "../audit";
import { config } from "../config";
import { one, pool, query } from "../db";
import { ServiceError } from "../errors";
import { sendEmail } from "../mailer";
import { SITE_NAME } from "../site";

type Q = pg.Pool | pg.PoolClient;
const TZ = () => config.ai.limitTimeZone;

// ---------- settings ----------

export type GlobalLimits = { dailyTaskLimit: number; monthlyBudget: number; currency: "USD" | "INR" };

export async function globalLimits(client: Q = pool): Promise<GlobalLimits> {
  const row = await one<{ daily_task_limit: number | null; monthly_budget: string | null; budget_currency: "USD" | "INR" | null }>(
    "SELECT daily_task_limit, monthly_budget, budget_currency FROM usage_limits WHERE scope = 'GLOBAL'",
    [],
    client,
  );
  return {
    dailyTaskLimit: row?.daily_task_limit ?? config.ai.dailyTaskLimit,
    monthlyBudget: row?.monthly_budget != null ? Number(row.monthly_budget) : config.ai.monthlyBudget,
    currency: row?.budget_currency ?? config.ai.budgetCurrency,
  };
}

export async function dailyLimitFor(userId: number, client: Q = pool) {
  const user = await one<{ daily_task_limit: number | null }>(
    "SELECT daily_task_limit FROM usage_limits WHERE scope = 'USER' AND user_id = $1",
    [userId],
    client,
  );
  return user?.daily_task_limit ?? (await globalLimits(client)).dailyTaskLimit;
}

// ---------- usage ----------

/** Generations started today (in AI_LIMIT_TIMEZONE). Failed ones don't count (FR-90). */
export async function dailyUsed(userId: number, client: Q = pool) {
  const row = await one<{ n: number }>(
    `SELECT count(*)::int AS n FROM task_generations g JOIN tasks t ON t.id = g.task_id
      WHERE t.user_id = $1 AND g.status <> 'FAILED'
        AND g.created_at >= (date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2)`,
    [userId, TZ()],
    client,
  );
  return row?.n ?? 0;
}

export type BudgetStatus = {
  currency: "USD" | "INR";
  budget: number;
  spent: number; // in the budget currency
  spentUsd: number;
  ratio: number; // spent / budget (0 when budget is 0 → treated as exhausted)
  level: "ok" | "warn" | "exhausted";
  month: string; // YYYY-MM
};

export async function budgetStatus(client: Q = pool): Promise<BudgetStatus> {
  const g = await globalLimits(client);
  const row = await one<{ usd: string; month: string }>(
    `SELECT COALESCE(sum(cost_estimate), 0) AS usd, to_char(now() AT TIME ZONE $1, 'YYYY-MM') AS month FROM ai_calls
      WHERE created_at >= (date_trunc('month', now() AT TIME ZONE $1) AT TIME ZONE $1)`,
    [TZ()],
    client,
  );
  const spentUsd = Number(row?.usd ?? 0);
  const spent = g.currency === "INR" ? spentUsd * config.ai.usdToInr : spentUsd;
  const ratio = g.monthlyBudget > 0 ? spent / g.monthlyBudget : 1;
  return {
    currency: g.currency,
    budget: g.monthlyBudget,
    spent: Math.round(spent * 100) / 100,
    spentUsd,
    ratio,
    level: ratio >= 1 ? "exhausted" : ratio >= 0.8 ? "warn" : "ok",
    month: row?.month ?? "",
  };
}

// ---------- checks (before any AI call) ----------

export const BUDGET_REACHED_MESSAGE =
  "The monthly AI budget has been reached, so new tasks are paused. An admin has been notified.";

/** Budget gate for any AI work. Throws 403 BUDGET_REACHED and alerts admins. */
export async function assertBudget(client: Q = pool) {
  const b = await budgetStatus(client);
  if (b.level === "exhausted") {
    await maybeAlertAdmins(b);
    throw new ServiceError(403, "BUDGET_REACHED", BUDGET_REACHED_MESSAGE);
  }
  return b;
}

/**
 * FR-88 gate for starting a generation (new task, regenerate, retry). Call inside the transaction
 * that inserts the generation: the advisory lock serialises one expert's concurrent requests.
 */
export async function assertCanGenerate(client: pg.PoolClient, userId: number) {
  await client.query("SELECT pg_advisory_xact_lock(7741, $1::int)", [userId]);
  await assertBudget(client);
  // One pg client runs one query at a time; issuing two at once is deprecated in pg >= 8.13.
  const limit = await dailyLimitFor(userId, client);
  const used = await dailyUsed(userId, client);
  if (used >= limit) {
    throw new ServiceError(
      429,
      "DAILY_LIMIT",
      `You've reached your daily limit of ${limit} task${limit === 1 ? "" : "s"}. It resets at midnight (${TZ()}).`,
      {},
    );
  }
  return { limit, used };
}

// ---------- after each AI call: cache spend, alert at 80% / 100% ----------

export async function afterAiCall() {
  const b = await budgetStatus();
  await pool.query(
    `INSERT INTO usage_limits (scope, spent_this_month) VALUES ('GLOBAL', $1)
     ON CONFLICT (scope) WHERE scope = 'GLOBAL' DO UPDATE SET spent_this_month = excluded.spent_this_month`,
    [b.spent],
  );
  await maybeAlertAdmins(b);
}

/** Emails every admin once per month per threshold (80%, 100%); the admin panel shows a banner. */
export async function maybeAlertAdmins(b: BudgetStatus) {
  if (b.level === "ok") return;
  const column = b.level === "exhausted" ? "alerted_100_month" : "alerted_80_month";
  const claimed = await pool.query(
    `INSERT INTO usage_limits (scope, ${column}) VALUES ('GLOBAL', $1)
     ON CONFLICT (scope) WHERE scope = 'GLOBAL' DO UPDATE SET ${column} = $1
       WHERE usage_limits.${column} IS DISTINCT FROM $1
     RETURNING id`,
    [b.month],
  );
  if (!claimed.rowCount) return; // already alerted this month
  const pct = Math.round(b.ratio * 100);
  await audit("AI_BUDGET_ALERT", { details: { level: b.level, percent: pct, month: b.month } });
  const admins = await query<{ email: string }>("SELECT email FROM users WHERE role = 'ADMIN' AND status = 'ACTIVE'");
  const subject =
    b.level === "exhausted"
      ? `${SITE_NAME}: monthly AI budget reached, new tasks are paused`
      : `${SITE_NAME}: ${pct}% of the monthly AI budget used`;
  for (const a of admins) {
    await sendEmail(
      a.email,
      subject,
      [
        `AI spend for ${b.month}: ${b.spent.toFixed(2)} ${b.currency} of ${b.budget.toFixed(2)} ${b.currency} (${pct}%).`,
        b.level === "exhausted"
          ? "New tasks and regenerations are refused until next month or until you raise the budget."
          : "At 100% new tasks will be refused.",
        "",
        `Adjust it in Admin → AI usage: ${config.appUrl}/admin?tab=ai`,
      ].join("\n"),
      "NOTICE",
    );
  }
}

export { toBudgetCurrency };
