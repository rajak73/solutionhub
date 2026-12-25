import "server-only";
import { AiCallError, estimateCostUsd, providerFor, type AiRequest, type AiResult, type Effort } from "../ai";
import { classifyAnthropicError } from "../ai/anthropic";
import { audit } from "../audit";
import { config } from "../config";
import { one, pool } from "../db";
import { redis } from "../redis";
import { appendLive, clearLive, publishTaskEvent, resetLive } from "./events";
import { afterAiCall, budgetStatus, BUDGET_REACHED_MESSAGE, maybeAlertAdmins } from "./limits";
import type { AiJob } from "./queue";
import { cancelKey } from "./service";
import { getTemplate, placeholdersIn, renderTemplate, type TemplateRow } from "./templates";

const REVIEW_MAX_TOKENS = 16_000;
const CANCEL_POLL_MS = 400;
const FLUSH_MS = 80;

/** Thrown to make BullMQ retry this job (with backoff). Anything else is final. */
export class RetryJob extends Error {}

type Ctx = { attempt: number; attempts: number };

function dateIn(tz: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, dateStyle: "short" }).format(new Date());
}

function promptValues(row: { task_code: string; brief: string; full_name: string }, template: TemplateRow) {
  return { task_id: row.task_code, task_brief: row.brief, expert_name: row.full_name, date: dateIn(config.ai.limitTimeZone), template_name: template.name };
}

/** The brief, put first in the user message, unless the template places it itself with {{task_brief}}. */
function briefFirst(brief: string, ...templates: string[]) {
  const placed = templates.some((t) => placeholdersIn(t).includes("task_brief"));
  return brief && !placed ? `<task_brief>\n${brief}\n</task_brief>\n\n` : "";
}

export async function runJob(job: AiJob, ctx: Ctx) {
  if (job.kind === "generate") return runGeneration(job, ctx);
  return runReview(job, ctx);
}

/** Streams one AI call into the live buffer, honours cancel + the 10-minute timeout, logs `ai_calls`. */
async function callAi(
  opts: {
    taskId: string;
    userId: number;
    purpose: "GENERATE" | "REVIEW";
    kind: "generation" | "review";
    itemId: number;
    req: AiRequest;
  },
): Promise<{ result?: AiResult; error?: AiCallError; cancelled: boolean }> {
  const provider = providerFor(opts.purpose);
  const cancel = new AbortController();
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(config.ai.jobTimeoutMs)]);

  // Reset before any timer starts, so a Redis failure here can't leave intervals running forever.
  await resetLive(opts.taskId, opts.kind, opts.itemId);

  // Coalesce tiny text deltas so we publish a few events per second, not hundreds.
  // Live streaming is best-effort: a failed Redis write must never break the chain (every later
  // flush would be skipped) or stop the call from being recorded in `ai_calls` below.
  let pending = "";
  let flushing: Promise<void> = Promise.resolve();
  const flush = () => {
    if (!pending) return flushing;
    const text = pending;
    pending = "";
    flushing = flushing
      .then(() => appendLive(opts.taskId, opts.kind, opts.itemId, text))
      .catch((err) => console.error(`[runner] live stream write failed for ${opts.kind} ${opts.itemId}:`, err));
    return flushing;
  };
  const flushTimer = setInterval(flush, FLUSH_MS);
  // A Redis error inside a timer would otherwise be an unhandled rejection and crash the worker.
  const cancelTimer = setInterval(() => {
    redis
      .exists(cancelKey(opts.kind, opts.itemId))
      .then((found) => {
        if (found) cancel.abort(new Error("cancelled"));
      })
      .catch((err) => console.error(`[runner] cancel check failed for ${opts.kind} ${opts.itemId}:`, err));
  }, CANCEL_POLL_MS);

  const started = Date.now();
  let result: AiResult | undefined;
  let error: AiCallError | undefined;
  try {
    result = await provider.stream(opts.req, (t) => (pending += t), signal);
  } catch (err) {
    error = err instanceof AiCallError ? err : classifyAnthropicError(err);
    if (!cancel.signal.aborted && signal.aborted) {
      error = new AiCallError("timeout", `The AI call took longer than ${Math.round(config.ai.jobTimeoutMs / 60000)} minutes.`, true);
    }
  } finally {
    clearInterval(flushTimer);
    clearInterval(cancelTimer);
    await flush();
  }
  const cancelled = cancel.signal.aborted;

  // FR-89 / AC-29: one row per call, success or not. Keys and prompts are never stored.
  const usage = result ?? error?.partial ?? {};
  const model = usage.model ?? opts.req.model;
  const tokens = {
    inputTokens: usage.inputTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
    cacheWriteTokens: usage.cacheWriteTokens ?? 0,
    cacheReadTokens: usage.cacheReadTokens ?? 0,
  };
  await pool.query(
    `INSERT INTO ai_calls (task_id, user_id, purpose, provider, model, effort, input_tokens, output_tokens, cost_estimate,
       latency_ms, status, error_code, attempt)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      opts.taskId,
      opts.userId,
      opts.purpose,
      provider.name,
      model,
      opts.req.effort,
      tokens.inputTokens + tokens.cacheWriteTokens + tokens.cacheReadTokens,
      tokens.outputTokens,
      estimateCostUsd(model, tokens),
      Date.now() - started,
      cancelled ? "CANCELLED" : result ? "OK" : error?.code === "refusal" ? "REFUSED" : "ERROR",
      cancelled ? "cancelled" : (error?.code ?? null),
      opts.req.attempt,
    ],
  );
  await afterAiCall();
  return { result, error, cancelled };
}

function failureMessage(error: AiCallError, ctx: Ctx) {
  return error.retryable && ctx.attempts > 1 ? `${error.message} Tried ${ctx.attempts} times.` : error.message;
}

// ---------- generation (FR-83) ----------

async function runGeneration(job: Extract<AiJob, { kind: "generate" }>, ctx: Ctx) {
  const row = await one<{
    status: string;
    runs: number;
    model: string;
    effort: Effort;
    user_id: number;
    task_code: string;
    brief: string;
    template_id: number;
    full_name: string;
  }>(
    `SELECT g.status, g.runs, g.model, g.effort, t.user_id, t.task_id AS task_code, t.brief, t.template_id, u.full_name
       FROM task_generations g JOIN tasks t ON t.id = g.task_id JOIN users u ON u.id = t.user_id
      WHERE g.id = $1`,
    [job.generationId],
  );
  // Cancelled, already done, or superseded by a newer run: nothing to do.
  if (!row || row.runs !== job.run || !["QUEUED", "RUNNING"].includes(row.status)) return;

  // FR-88: the budget is checked again right before the call.
  const budget = await budgetStatus();
  if (budget.level === "exhausted") {
    await maybeAlertAdmins(budget);
    return finishGeneration(job, "FAILED", { error: BUDGET_REACHED_MESSAGE });
  }

  await pool.query("UPDATE task_generations SET status = 'RUNNING' WHERE id = $1 AND status IN ('QUEUED', 'RUNNING')", [job.generationId]);
  await pool.query("UPDATE tasks SET status = 'GENERATING', updated_at = now() WHERE id = $1 AND status IN ('QUEUED', 'GENERATING')", [job.taskId]);
  await publishTaskEvent(job.taskId, {
    type: "status",
    status: "GENERATING",
    message: ctx.attempt > 1 ? `Retrying (attempt ${ctx.attempt} of ${ctx.attempts})…` : undefined,
  });

  const template = (await getTemplate(row.template_id))!; // the version pinned to this task (AC-30)
  const values = promptValues(row, template);
  const out = await callAi({
    taskId: job.taskId,
    userId: row.user_id,
    purpose: "GENERATE",
    kind: "generation",
    itemId: job.generationId,
    req: {
      model: row.model,
      effort: row.effort,
      maxOutputTokens: template.max_output_tokens,
      system: renderTemplate(template.system_prompt, values),
      user: briefFirst(row.brief, template.system_prompt, template.user_prompt_template) + renderTemplate(template.user_prompt_template, values),
      run: job.run,
      attempt: ctx.attempt,
    },
  });

  if (out.cancelled) return; // the cancel endpoint already set the statuses
  if (out.result) {
    await finishGeneration(job, "DONE", { output: out.result.text, truncated: out.result.truncated });
    await audit("TASK_GENERATED", { userId: row.user_id, details: { task: job.taskId, generationId: job.generationId, model: out.result.model } });
    return;
  }
  const error = out.error!;
  if (error.retryable && ctx.attempt < ctx.attempts) throw new RetryJob(error.message);
  await finishGeneration(job, "FAILED", { error: failureMessage(error, ctx) });
  await audit("TASK_FAILED", { userId: row.user_id, details: { task: job.taskId, generationId: job.generationId, code: error.code } });
}

async function finishGeneration(
  job: Extract<AiJob, { kind: "generate" }>,
  status: "DONE" | "FAILED",
  r: { output?: string; truncated?: boolean; error?: string },
) {
  const updated = await pool.query(
    `UPDATE task_generations SET status = $2, output = $3, truncated = $4, error_message = $5, finished_at = now()
      WHERE id = $1 AND status IN ('QUEUED', 'RUNNING')`,
    [job.generationId, status, r.output ?? null, r.truncated ?? false, r.error ?? null],
  );
  if (!updated.rowCount) return; // cancelled meanwhile
  if (status === "DONE") {
    await pool.query(
      `UPDATE tasks SET status = 'AWAITING_RESPONSE', generated_output = $2, error_message = NULL, updated_at = now()
        WHERE id = $1 AND status IN ('QUEUED', 'GENERATING')`,
      [job.taskId, r.output],
    );
  } else {
    await pool.query(
      "UPDATE tasks SET status = 'FAILED', error_message = $2, updated_at = now() WHERE id = $1 AND status IN ('QUEUED', 'GENERATING')",
      [job.taskId, r.error],
    );
  }
  await clearLive(job.taskId);
  await publishTaskEvent(job.taskId, { type: "status", status: status === "DONE" ? "AWAITING_RESPONSE" : "FAILED", message: r.error });
}

// ---------- review (FR-85) ----------

async function runReview(job: Extract<AiJob, { kind: "review" }>, ctx: Ctx) {
  const row = await one<{
    status: string;
    runs: number;
    pasted_text: string;
    review_model: string;
    generation_version: number;
    user_id: number;
    task_code: string;
    brief: string;
    template_id: number;
    full_name: string;
  }>(
    `SELECT r.status, r.runs, r.pasted_text, r.review_model, r.generation_version, t.user_id, t.task_id AS task_code,
            t.brief, t.template_id, u.full_name
       FROM task_responses r JOIN tasks t ON t.id = r.task_id JOIN users u ON u.id = t.user_id
      WHERE r.id = $1`,
    [job.responseId],
  );
  if (!row || row.runs !== job.run || !["QUEUED", "RUNNING"].includes(row.status)) return;

  const budget = await budgetStatus();
  if (budget.level === "exhausted") {
    await maybeAlertAdmins(budget);
    return finishReview(job, "FAILED", { error: BUDGET_REACHED_MESSAGE });
  }

  const draft = await one<{ output: string | null }>(
    "SELECT output FROM task_generations WHERE task_id = $1 AND version = $2",
    [job.taskId, row.generation_version],
  );
  await pool.query("UPDATE task_responses SET status = 'RUNNING' WHERE id = $1 AND status IN ('QUEUED', 'RUNNING')", [job.responseId]);
  await publishTaskEvent(job.taskId, {
    type: "status",
    status: "REVIEWING",
    message: ctx.attempt > 1 ? `Retrying (attempt ${ctx.attempt} of ${ctx.attempts})…` : undefined,
  });

  const template = (await getTemplate(row.template_id))!;
  const values = promptValues(row, template);
  const out = await callAi({
    taskId: job.taskId,
    userId: row.user_id,
    purpose: "REVIEW",
    kind: "review",
    itemId: job.responseId,
    req: {
      model: row.review_model,
      effort: config.ai.reviewEffort,
      maxOutputTokens: REVIEW_MAX_TOKENS,
      system: renderTemplate(template.review_prompt, values),
      user: briefFirst(row.brief, template.review_prompt) + [
        `Task ID: ${row.task_code}`,
        "",
        "<ai_draft>",
        draft?.output ?? "",
        "</ai_draft>",
        "",
        "<expert_response>",
        row.pasted_text,
        "</expert_response>",
      ].join("\n"),
      run: job.run,
      attempt: ctx.attempt,
    },
  });

  if (out.cancelled) return;
  if (out.result) {
    await finishReview(job, "DONE", { review: out.result.text });
    await audit("TASK_REVIEWED", { userId: row.user_id, details: { task: job.taskId, responseId: job.responseId, model: out.result.model } });
    return;
  }
  const error = out.error!;
  if (error.retryable && ctx.attempt < ctx.attempts) throw new RetryJob(error.message);
  await finishReview(job, "FAILED", { error: failureMessage(error, ctx) });
  await audit("TASK_FAILED", { userId: row.user_id, details: { task: job.taskId, responseId: job.responseId, code: error.code } });
}

async function finishReview(job: Extract<AiJob, { kind: "review" }>, status: "DONE" | "FAILED", r: { review?: string; error?: string }) {
  const updated = await pool.query(
    `UPDATE task_responses SET status = $2, review_output = $3, error_message = $4, finished_at = now()
      WHERE id = $1 AND status IN ('QUEUED', 'RUNNING')`,
    [job.responseId, status, r.review ?? null, r.error ?? null],
  );
  if (!updated.rowCount) return;
  await pool.query(
    `UPDATE tasks SET status = $2, error_message = $3, updated_at = now() WHERE id = $1 AND status = 'REVIEWING'`,
    [job.taskId, status === "DONE" ? "READY" : "FAILED", r.error ?? null],
  );
  await clearLive(job.taskId);
  await publishTaskEvent(job.taskId, { type: "status", status: status === "DONE" ? "READY" : "FAILED", message: r.error });
}
