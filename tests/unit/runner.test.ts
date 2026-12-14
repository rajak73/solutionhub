import { afterAll, describe, expect, it, vi } from "vitest";

// Every live-stream write fails, as if Redis dropped mid-call.
vi.mock("@/lib/tasks/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/tasks/events")>();
  return { ...actual, appendLive: vi.fn(async () => Promise.reject(new Error("redis down"))) };
});

import { pool } from "@/lib/db";
import { runJob } from "@/lib/tasks/runner";
import { createUser } from "../helpers/fixtures";

describe("AI job runner resilience", () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  afterAll(() => errors.mockRestore());

  it("still finishes the task and records usage when live-stream writes fail", async () => {
    const u = await createUser();
    const tpl = (
      await pool.query(
        `INSERT INTO prompt_templates (name, system_prompt, user_prompt_template, generation_model, effort, max_output_tokens, review_model, review_prompt)
         VALUES ('R', 's', 'Task ID: {{task_id}}', 'mock-fast', 'low', 1000, 'mock-fast', 'r') RETURNING id`,
      )
    ).rows[0].id;
    const taskId = (
      await pool.query(
        "INSERT INTO tasks (user_id, task_id, template_id, template_version, status, current_generation) VALUES ($1, $2, $3, 1, 'QUEUED', 1) RETURNING id",
        [u.id, `R-${Math.random().toString(36).slice(2, 9)}`, tpl],
      )
    ).rows[0].id as string;
    const generationId = (
      await pool.query("INSERT INTO task_generations (task_id, version, model, effort) VALUES ($1, 1, 'mock-fast', 'low') RETURNING id", [taskId])
    ).rows[0].id as number;

    await runJob({ kind: "generate", taskId, generationId, run: 1 }, { attempt: 1, attempts: 1 });

    const gen = (await pool.query("SELECT status, output FROM task_generations WHERE id = $1", [generationId])).rows[0];
    expect(gen.status).toBe("DONE");
    expect(gen.output).toMatch(/structured draft/);
    const calls = (await pool.query("SELECT status FROM ai_calls WHERE task_id = $1", [taskId])).rows;
    expect(calls).toEqual([{ status: "OK" }]);
    expect(errors).toHaveBeenCalledWith(expect.stringMatching(/live stream write failed/), expect.any(Error));
  });
});
