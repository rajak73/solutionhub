import "server-only";
import type pg from "pg";
import { audit } from "../audit";
import { config } from "../config";
import { isUniqueViolation, one, pool, query, tx } from "../db";
import { ServiceError } from "../errors";
import { hit } from "../rate-limit";
import { redis } from "../redis";
import { clearLive, publishTaskEvent } from "./events";
import { assertBudget, assertCanGenerate, dailyLimitFor, dailyUsed } from "./limits";
import { enqueue, removeIfWaiting } from "./queue";
import { fromStatesFor, type TaskStatus } from "./state";
import { TASK_ID_RE, getTemplate } from "./templates";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_RESPONSE_CHARS = 100_000; // FR-84
export const MAX_BRIEF_CHARS = 50_000;

const notFound = () => new ServiceError(404, "NOT_FOUND", "Task not found.");

type TaskRow = {
  id: string;
  user_id: number;
  task_id: string;
  template_id: number;
  template_version: number;
  status: TaskStatus;
  generated_output: string | null;
  current_generation: number;
  expert_notes: string;
  brief: string;
  error_message: string | null;
  created_at: Date;
  updated_at: Date;
};

/** Ownership check (AC-28): the task must belong to this expert, otherwise it "doesn't exist". */
async function ownTask(userId: number, id: string, client: pg.Pool | pg.PoolClient = pool, lock = false) {
  if (!UUID_RE.test(id)) throw notFound();
  const row = await one<TaskRow>(
    `SELECT * FROM tasks WHERE id = $1 AND user_id = $2 ${lock ? "FOR UPDATE" : ""}`,
    [id, userId],
    client,
  );
  if (!row) throw notFound();
  return row;
}

export async function getOwnedTask(userId: number, id: string) {
  try {
    return await ownTask(userId, id);
  } catch {
    return null;
  }
}

/** Conditional status move: succeeds only from a status that allows it (see state.ts). */
async function moveStatus(client: pg.PoolClient | pg.Pool, id: string, to: TaskStatus, extra = "", params: unknown[] = []) {
  const res = await client.query(
    `UPDATE tasks SET status = $2, updated_at = now() ${extra} WHERE id = $1 AND status = ANY($3::text[])`,
    [id, to, fromStatesFor(to), ...params],
  );
  if (!res.rowCount) throw new ServiceError(409, "INVALID_STATE", "This action isn't possible right now. Refresh the page.");
}

// ---------- list (FR-80) ----------

export async function listTasks(userId: number, opts: { q?: string; page?: number; pageSize?: number }) {
  const pageSize = Math.min(Math.max(opts.pageSize ?? 20, 1), 100);
  const page = Math.max(opts.page ?? 1, 1);
  const q = (opts.q ?? "").trim().slice(0, 64);
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const where = "t.user_id = $1 AND ($2 = '' OR t.task_id ILIKE $3)";
  const [rows, total] = await Promise.all([
    query<{ id: string; task_id: string; template_name: string; template_version: number; status: TaskStatus; created_at: Date; updated_at: Date }>(
      `SELECT t.id, t.task_id, p.name AS template_name, t.template_version, t.status, t.created_at, t.updated_at
         FROM tasks t JOIN prompt_templates p ON p.id = t.template_id
        WHERE ${where} ORDER BY t.updated_at DESC LIMIT $4 OFFSET $5`,
      [userId, q, like, pageSize, (page - 1) * pageSize],
    ),
    one<{ n: number }>(`SELECT count(*)::int AS n FROM tasks t WHERE ${where}`, [userId, q, like]),
  ]);
  return { tasks: rows, total: total?.n ?? 0, page, pageSize };
}

export async function limitsFor(userId: number) {
  const [limit, used] = await Promise.all([dailyLimitFor(userId), dailyUsed(userId)]);
  return { dailyLimit: limit, usedToday: used };
}

// ---------- create (FR-81, FR-87, AC-22) ----------

export async function createTask(userId: number, rawTaskId: string, templateId: number, ip: string, rawBrief = "") {
  const taskId = rawTaskId.trim();
  const brief = rawBrief.replace(/\r\n/g, "\n").trim();
  const fields: Record<string, string> = {};
  if (!TASK_ID_RE.test(taskId)) fields.taskId = "Task ID: 3–64 characters, letters, digits, - and _ only.";
  if (brief.length > MAX_BRIEF_CHARS) fields.brief = `Keep the brief under ${MAX_BRIEF_CHARS.toLocaleString("en-IN")} characters.`;
  if (Object.keys(fields).length) throw new ServiceError(400, "VALIDATION", "Please fix the highlighted fields.", fields);
  if ((await hit(`task-create:${userId}`, 60_000)) > config.ai.taskCreatePerMin) {
    throw new ServiceError(429, "RATE_LIMITED", "Too many new tasks at once. Wait a minute and try again.");
  }

  // FR-87: one record per Task ID; opening it again shows the existing record.
  const existing = await one<{ id: string }>("SELECT id FROM tasks WHERE user_id = $1 AND lower(task_id) = lower($2)", [userId, taskId]);
  if (existing) return { id: existing.id, existing: true };

  const template = Number.isInteger(templateId) ? await getTemplate(templateId) : undefined;
  if (!template || !template.is_current || !template.is_active) {
    throw new ServiceError(400, "VALIDATION", "Please fix the highlighted fields.", { templateId: "Choose a template from the list." });
  }

  let created: { id: string; generationId: number };
  try {
    created = await tx(async (client) => {
      await assertCanGenerate(client, userId); // FR-88: before any AI call
      const t = (
        await client.query<{ id: string }>(
          `INSERT INTO tasks (user_id, task_id, template_id, template_version, status, current_generation, brief)
           VALUES ($1, $2, $3, $4, 'QUEUED', 1, $5) RETURNING id`,
          [userId, taskId, template.id, template.version, brief],
        )
      ).rows[0];
      const g = (
        await client.query<{ id: number }>(
          "INSERT INTO task_generations (task_id, version, model, effort) VALUES ($1, 1, $2, $3) RETURNING id",
          [t.id, template.generation_model, template.effort],
        )
      ).rows[0];
      await audit("TASK_CREATED", { userId, ip, client, details: { task: t.id, taskId, templateId: template.id, version: template.version } });
      return { id: t.id, generationId: g.id };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      const again = await one<{ id: string }>("SELECT id FROM tasks WHERE user_id = $1 AND lower(task_id) = lower($2)", [userId, taskId]);
      if (again) return { id: again.id, existing: true };
    }
    throw err;
  }
  const jobId = await enqueue({ kind: "generate", taskId: created.id, generationId: created.generationId, run: 1 });
  await pool.query("UPDATE task_generations SET job_id = $2 WHERE id = $1", [created.generationId, jobId]);
  return { id: created.id, existing: false };
}

// ---------- detail ----------

export async function taskDetail(userId: number, id: string) {
  const t = await ownTask(userId, id);
  const [template, generations, responses] = await Promise.all([
    one<{ name: string; version: number; review_model: string }>("SELECT name, version, review_model FROM prompt_templates WHERE id = $1", [t.template_id]),
    query<{ version: number; status: string; output: string | null; truncated: boolean; model: string; effort: string; error_message: string | null; created_at: Date; finished_at: Date | null }>(
      "SELECT version, status, output, truncated, model, effort, error_message, created_at, finished_at FROM task_generations WHERE task_id = $1 ORDER BY version DESC",
      [t.id],
    ),
    query<{ id: number; generation_version: number; pasted_text: string; review_output: string | null; review_model: string; status: string; error_message: string | null; created_at: Date; finished_at: Date | null }>(
      "SELECT id, generation_version, pasted_text, review_output, review_model, status, error_message, created_at, finished_at FROM task_responses WHERE task_id = $1 ORDER BY created_at DESC",
      [t.id],
    ),
  ]);
  const running = t.status === "QUEUED" || t.status === "GENERATING" || t.status === "REVIEWING";
  // Never includes prompts (FR-82, AC-32): only outputs, statuses and model names.
  return {
    id: t.id,
    taskId: t.task_id,
    status: t.status,
    errorMessage: t.error_message,
    template: { name: template?.name ?? "", version: t.template_version },
    brief: t.brief,
    generatedOutput: t.generated_output,
    currentGeneration: t.current_generation,
    generations: generations.map((g) => ({
      version: g.version,
      status: g.status,
      output: g.output,
      truncated: g.truncated,
      model: g.model,
      effort: g.effort,
      error: g.error_message,
      createdAt: g.created_at,
      finishedAt: g.finished_at,
    })),
    responses: responses.map((r) => ({
      id: r.id,
      generationVersion: r.generation_version,
      text: r.pasted_text,
      review: r.review_output,
      reviewModel: r.review_model,
      status: r.status,
      error: r.error_message,
      createdAt: r.created_at,
      finishedAt: r.finished_at,
    })),
    notes: t.expert_notes,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
    actions: {
      respond: !!t.generated_output && !running,
      regenerate: !running,
      cancel: running,
      retry: t.status === "FAILED",
    },
  };
}

// ---------- respond (FR-84, FR-85, AC-24) ----------

export async function submitResponse(userId: number, id: string, rawText: string, ip: string) {
  const text = rawText.replace(/\r\n/g, "\n");
  if (!text.trim()) throw new ServiceError(400, "VALIDATION", "Please fix the highlighted fields.", { pastedText: "Paste or write your response first." });
  if (text.length > MAX_RESPONSE_CHARS) {
    throw new ServiceError(400, "VALIDATION", "Please fix the highlighted fields.", { pastedText: `Keep it under ${MAX_RESPONSE_CHARS.toLocaleString("en-IN")} characters.` });
  }
  const queued = await tx(async (client) => {
    const t = await ownTask(userId, id, client, true);
    if (!t.generated_output) throw new ServiceError(409, "INVALID_STATE", "Wait for the AI draft before submitting a response.");
    await assertBudget(client); // FR-88: before the review call
    const template = await getTemplate(t.template_id, client);
    const r = (
      await client.query<{ id: number }>(
        "INSERT INTO task_responses (task_id, generation_version, pasted_text, review_model) VALUES ($1, $2, $3, $4) RETURNING id",
        [t.id, t.current_generation, text, template!.review_model],
      )
    ).rows[0];
    await moveStatus(client, t.id, "REVIEWING", ", error_message = NULL");
    return { taskId: t.id, responseId: r.id };
  });
  const jobId = await enqueue({ kind: "review", taskId: queued.taskId, responseId: queued.responseId, run: 1 });
  await pool.query("UPDATE task_responses SET job_id = $2 WHERE id = $1", [queued.responseId, jobId]);
  await publishTaskEvent(queued.taskId, { type: "status", status: "REVIEWING" });
  void ip;
  return { responseId: queued.responseId };
}

// ---------- regenerate (FR-86) ----------

export async function regenerate(userId: number, id: string, ip: string) {
  const q = await tx(async (client) => {
    const t = await ownTask(userId, id, client, true);
    await assertCanGenerate(client, userId); // counts toward the daily limit
    const template = await getTemplate(t.template_id, client); // the version this task uses
    const version = t.current_generation + 1;
    const g = (
      await client.query<{ id: number }>(
        "INSERT INTO task_generations (task_id, version, model, effort) VALUES ($1, $2, $3, $4) RETURNING id",
        [t.id, version, template!.generation_model, template!.effort],
      )
    ).rows[0];
    await moveStatus(client, t.id, "QUEUED", ", current_generation = $4, error_message = NULL", [version]);
    await audit("TASK_REGENERATED", { userId, ip, client, details: { task: t.id, version } });
    return { taskId: t.id, generationId: g.id, version };
  });
  const jobId = await enqueue({ kind: "generate", taskId: q.taskId, generationId: q.generationId, run: 1 });
  await pool.query("UPDATE task_generations SET job_id = $2 WHERE id = $1", [q.generationId, jobId]);
  await publishTaskEvent(q.taskId, { type: "status", status: "QUEUED" });
  return { version: q.version };
}

// ---------- cancel (FR-86) ----------

export const cancelKey = (kind: "generation" | "review", itemId: number) => `ai-cancel:${kind}:${itemId}`;

export async function cancel(userId: number, id: string, ip: string) {
  const r = await tx(async (client) => {
    const t = await ownTask(userId, id, client, true);
    const gen = (
      await client.query<{ id: number; job_id: string | null }>(
        "SELECT id, job_id FROM task_generations WHERE task_id = $1 AND status IN ('QUEUED', 'RUNNING') ORDER BY version DESC LIMIT 1",
        [t.id],
      )
    ).rows[0];
    const resp = gen
      ? undefined
      : (
          await client.query<{ id: number; job_id: string | null }>(
            "SELECT id, job_id FROM task_responses WHERE task_id = $1 AND status IN ('QUEUED', 'RUNNING') ORDER BY created_at DESC LIMIT 1",
            [t.id],
          )
        ).rows[0];
    if (gen) {
      await client.query("UPDATE task_generations SET status = 'CANCELLED', finished_at = now() WHERE id = $1", [gen.id]);
    } else if (resp) {
      await client.query("UPDATE task_responses SET status = 'CANCELLED', finished_at = now() WHERE id = $1", [resp.id]);
    }
    await moveStatus(client, t.id, "CANCELLED");
    await audit("TASK_CANCELLED", { userId, ip, client, details: { task: t.id } });
    return { taskId: t.id, kind: gen ? ("generation" as const) : ("review" as const), item: gen ?? resp };
  });
  if (r.item) {
    // Tell a running worker to stop streaming; drop the job if it hasn't started.
    await redis.set(cancelKey(r.kind, r.item.id), "1", "EX", 3600);
    await removeIfWaiting(r.item.job_id);
  }
  await clearLive(r.taskId);
  await publishTaskEvent(r.taskId, { type: "status", status: "CANCELLED" });
  return { ok: true };
}

// ---------- retry (FR-90, AC-31) ----------

export async function retry(userId: number, id: string, ip: string) {
  const r = await tx(async (client) => {
    const t = await ownTask(userId, id, client, true);
    if (t.status !== "FAILED") throw new ServiceError(409, "INVALID_STATE", "Only a failed task can be retried.");
    const gen = (
      await client.query<{ id: number; runs: number; status: string }>(
        "SELECT id, runs, status FROM task_generations WHERE task_id = $1 ORDER BY version DESC LIMIT 1",
        [t.id],
      )
    ).rows[0];
    if (gen?.status === "FAILED") {
      await assertCanGenerate(client, userId);
      await client.query(
        "UPDATE task_generations SET status = 'QUEUED', runs = runs + 1, error_message = NULL, finished_at = NULL, created_at = now() WHERE id = $1",
        [gen.id],
      );
      await moveStatus(client, t.id, "QUEUED", ", error_message = NULL");
      return { kind: "generate" as const, taskId: t.id, itemId: gen.id, run: gen.runs + 1 };
    }
    const resp = (
      await client.query<{ id: number; runs: number }>(
        "SELECT id, runs FROM task_responses WHERE task_id = $1 AND status = 'FAILED' ORDER BY created_at DESC LIMIT 1",
        [t.id],
      )
    ).rows[0];
    if (!resp) throw new ServiceError(409, "INVALID_STATE", "There is nothing to retry.");
    await assertBudget(client);
    await client.query("UPDATE task_responses SET status = 'QUEUED', runs = runs + 1, error_message = NULL, finished_at = NULL WHERE id = $1", [resp.id]);
    await moveStatus(client, t.id, "REVIEWING", ", error_message = NULL");
    return { kind: "review" as const, taskId: t.id, itemId: resp.id, run: resp.runs + 1 };
  });
  const job =
    r.kind === "generate"
      ? { kind: "generate" as const, taskId: r.taskId, generationId: r.itemId, run: r.run }
      : { kind: "review" as const, taskId: r.taskId, responseId: r.itemId, run: r.run };
  const jobId = await enqueue(job);
  await pool.query(`UPDATE ${r.kind === "generate" ? "task_generations" : "task_responses"} SET job_id = $2 WHERE id = $1`, [r.itemId, jobId]);
  await publishTaskEvent(r.taskId, { type: "status", status: r.kind === "generate" ? "QUEUED" : "REVIEWING" });
  void ip;
  return { ok: true };
}

// ---------- notes (FR-86) ----------

export async function updateNotes(userId: number, id: string, notes: unknown) {
  if (typeof notes !== "string") throw new ServiceError(400, "VALIDATION", "Send the notes as text.");
  if (notes.length > 20_000) throw new ServiceError(400, "VALIDATION", "Notes are too long (max 20,000 characters).");
  const t = await ownTask(userId, id);
  await pool.query("UPDATE tasks SET expert_notes = $2 WHERE id = $1", [t.id, notes]);
  return { ok: true };
}
