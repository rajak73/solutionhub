import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { classifyAnthropicError } from "@/lib/ai/anthropic";
import { mockProvider } from "@/lib/ai/mock";
import { estimateCostUsd, priceFor } from "@/lib/ai/pricing";
import { AiCallError, type AiRequest } from "@/lib/ai/types";
import { pool } from "@/lib/db";
import { ServiceError } from "@/lib/errors";
import { assertCanGenerate, budgetStatus, dailyLimitFor, dailyUsed } from "@/lib/tasks/limits";
import { TRANSITIONS, canTransition, fromStatesFor, TASK_STATUSES } from "@/lib/tasks/state";
import { placeholdersIn, renderTemplate, TASK_ID_RE, validateTemplate, type TemplateInput } from "@/lib/tasks/templates";
import { taskDetail, updateNotes, getOwnedTask } from "@/lib/tasks/service";
import { tx } from "@/lib/db";
import { createUser } from "../helpers/fixtures";

const GOOD: TemplateInput = {
  name: "General",
  taskType: "general",
  systemPrompt: "You help {{expert_name}}.",
  userPromptTemplate: "Task ID: {{task_id}} on {{date}}",
  generationModel: "claude-opus-5-5",
  effort: "high",
  maxOutputTokens: 64000,
  reviewModel: "claude-sonnet-5-5",
  reviewPrompt: "Review {{task_id}}.",
  isActive: true,
};

describe("template rendering (FR-82)", () => {
  it("fills placeholders, tolerating spaces inside the braces", () => {
    expect(renderTemplate("Task {{task_id}} for {{ expert_name }}", { task_id: "TSK-1", expert_name: "Asha" })).toBe("Task TSK-1 for Asha");
  });
  it("leaves unknown placeholders untouched and lists the ones present", () => {
    expect(renderTemplate("{{nope}} {{task_id}}", { task_id: "X" })).toBe("{{nope}} X");
    expect(placeholdersIn("{{a}} {{b}} {{a}}")).toEqual(["a", "b"]);
  });
  it("validates templates: {{task_id}} required, known placeholders, models, effort, token range", () => {
    expect(() => validateTemplate(GOOD)).not.toThrow();
    const fields = (t: Partial<TemplateInput>) => {
      try {
        validateTemplate({ ...GOOD, ...t });
        return {};
      } catch (e) {
        return (e as ServiceError).fields;
      }
    };
    expect(fields({ userPromptTemplate: "no id" }).userPromptTemplate).toMatch(/task_id/);
    expect(fields({ systemPrompt: "{{api_key}}" }).systemPrompt).toMatch(/Unknown placeholder/);
    expect(fields({ userPromptTemplate: "Task ID: {{task_id}}\n{{task_brief}}", reviewPrompt: "Brief: {{task_brief}}" })).toEqual({});
    expect(fields({ effort: "max" }).effort).toBeTruthy();
    expect(fields({ maxOutputTokens: 200000 }).maxOutputTokens).toBeTruthy();
    expect(fields({ generationModel: "Claude Opus!" }).generationModel).toBeTruthy();
  });
  it("Task ID format (FR-81)", () => {
    for (const ok of ["TSK-12345", "abc", "a_b-c", "x".repeat(64)]) expect(TASK_ID_RE.test(ok)).toBe(true);
    for (const bad of ["ab", "x".repeat(65), "has space", "émoji", "a/b"]) expect(TASK_ID_RE.test(bad)).toBe(false);
  });
});

describe("task state machine", () => {
  it("allows the BRD flow and refuses skips", () => {
    expect(canTransition("QUEUED", "GENERATING")).toBe(true);
    expect(canTransition("GENERATING", "AWAITING_RESPONSE")).toBe(true);
    expect(canTransition("AWAITING_RESPONSE", "REVIEWING")).toBe(true);
    expect(canTransition("REVIEWING", "READY")).toBe(true);
    expect(canTransition("READY", "REVIEWING")).toBe(true); // revised response
    expect(canTransition("FAILED", "QUEUED")).toBe(true); // retry
    expect(canTransition("QUEUED", "READY")).toBe(false);
    expect(canTransition("GENERATING", "REVIEWING")).toBe(false);
    expect(canTransition("READY", "GENERATING")).toBe(false);
  });
  it("every status has an exit and only known targets", () => {
    for (const s of TASK_STATUSES) {
      expect(TRANSITIONS[s].length).toBeGreaterThan(0);
      for (const t of TRANSITIONS[s]) expect(TASK_STATUSES).toContain(t);
    }
    expect(fromStatesFor("REVIEWING").sort()).toEqual(["AWAITING_RESPONSE", "CANCELLED", "FAILED", "READY"]);
  });
});

describe("cost estimate (FR-89)", () => {
  it("uses per-model list prices (USD / million tokens)", () => {
    expect(estimateCostUsd("claude-opus-5-5", { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBe(24);
    expect(estimateCostUsd("claude-sonnet-5-5", { inputTokens: 1_000_000, outputTokens: 0 })).toBe(2);
    expect(estimateCostUsd("claude-haiku-5-5", { inputTokens: 0, outputTokens: 1_000_000 })).toBe(0.5);
  });
  it("prices cache writes at 1.25x and reads at 0.1x input", () => {
    expect(estimateCostUsd("claude-opus-5-5", { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 1_000_000, cacheReadTokens: 1_000_000 })).toBeCloseTo(5 + 0.4);
  });
  it("unknown models never under-count (most expensive price); mock is priced like Opus 5.5", () => {
    expect(priceFor("some-new-model")).toEqual({ in: 10, out: 50 });
    expect(priceFor("mock-slow-120")).toEqual({ in: 4, out: 20 });
  });
});

describe("limits (FR-88, FR-90)", () => {
  async function seedTask(userId: number) {
    const tpl = (
      await pool.query(
        `INSERT INTO prompt_templates (name, system_prompt, user_prompt_template, generation_model, effort, max_output_tokens, review_model, review_prompt)
         VALUES ('L', 's', 'Task ID: {{task_id}}', 'mock-fast', 'low', 1000, 'mock-fast', 'r') RETURNING id`,
      )
    ).rows[0].id;
    const t = (
      await pool.query(
        "INSERT INTO tasks (user_id, task_id, template_id, template_version) VALUES ($1, $2, $3, 1) RETURNING id",
        [userId, `U-${Math.random().toString(36).slice(2, 9)}`, tpl],
      )
    ).rows[0].id;
    return t as string;
  }

  it("daily usage counts today's generations but not FAILED ones", async () => {
    const u = await createUser();
    const t = await seedTask(u.id);
    await pool.query(
      "INSERT INTO task_generations (task_id, version, model, effort, status) VALUES ($1, 1, 'm', 'low', 'DONE'), ($1, 2, 'm', 'low', 'FAILED'), ($1, 3, 'm', 'low', 'CANCELLED')",
      [t],
    );
    await pool.query("INSERT INTO task_generations (task_id, version, model, effort, status, created_at) VALUES ($1, 4, 'm', 'low', 'DONE', now() - interval '2 days')", [t]);
    expect(await dailyUsed(u.id)).toBe(2);
  });

  it("per-user override beats the global default (20)", async () => {
    const u = await createUser();
    expect(await dailyLimitFor(u.id)).toBe(20);
    await pool.query("INSERT INTO usage_limits (scope, user_id, daily_task_limit) VALUES ('USER', $1, 3)", [u.id]);
    expect(await dailyLimitFor(u.id)).toBe(3);
  });

  it("refuses at the daily limit before any AI call", async () => {
    const u = await createUser();
    await pool.query("INSERT INTO usage_limits (scope, user_id, daily_task_limit) VALUES ('USER', $1, 1)", [u.id]);
    const t = await seedTask(u.id);
    await pool.query("INSERT INTO task_generations (task_id, version, model, effort) VALUES ($1, 1, 'm', 'low')", [t]);
    await expect(tx((c) => assertCanGenerate(c, u.id))).rejects.toMatchObject({ code: "DAILY_LIMIT", status: 429 });
  });

  it("budget: ok → warn at 80% → exhausted at 100%, in USD or INR", async () => {
    await pool.query("DELETE FROM ai_calls");
    await pool.query("INSERT INTO usage_limits (scope, monthly_budget, budget_currency) VALUES ('GLOBAL', 10, 'USD') ON CONFLICT (scope) WHERE scope = 'GLOBAL' DO UPDATE SET monthly_budget = 10, budget_currency = 'USD'");
    expect((await budgetStatus()).level).toBe("ok");
    await pool.query("INSERT INTO ai_calls (purpose, provider, model, status, cost_estimate) VALUES ('GENERATE', 'mock', 'm', 'OK', 8.5)");
    expect((await budgetStatus()).level).toBe("warn");
    await pool.query("INSERT INTO ai_calls (purpose, provider, model, status, cost_estimate) VALUES ('GENERATE', 'mock', 'm', 'ERROR', 2)");
    const b = await budgetStatus();
    expect(b.level).toBe("exhausted");
    expect(b.spent).toBe(10.5);
    const u = await createUser();
    await expect(tx((c) => assertCanGenerate(c, u.id))).rejects.toMatchObject({ code: "BUDGET_REACHED", status: 403 });
    // INR budget: 10.5 USD ≈ 882 INR at 84
    await pool.query("UPDATE usage_limits SET monthly_budget = 1000, budget_currency = 'INR' WHERE scope = 'GLOBAL'");
    expect(await budgetStatus()).toMatchObject({ currency: "INR", spent: 882, level: "warn" });
    await pool.query("DELETE FROM ai_calls");
    await pool.query("DELETE FROM usage_limits WHERE scope = 'GLOBAL'");
  });
});

describe("ownership (AC-28)", () => {
  it("other experts' tasks don't exist for them", async () => {
    const owner = await createUser();
    const other = await createUser();
    const tpl = (
      await pool.query(
        `INSERT INTO prompt_templates (name, system_prompt, user_prompt_template, generation_model, effort, max_output_tokens, review_model, review_prompt)
         VALUES ('O', 's', 'Task ID: {{task_id}}', 'mock-fast', 'low', 1000, 'mock-fast', 'r') RETURNING id`,
      )
    ).rows[0].id;
    const id = (await pool.query("INSERT INTO tasks (user_id, task_id, template_id, template_version) VALUES ($1, 'OWN-1', $2, 1) RETURNING id", [owner.id, tpl])).rows[0].id;
    expect(await getOwnedTask(owner.id, id)).toBeTruthy();
    expect(await getOwnedTask(other.id, id)).toBeNull();
    await expect(taskDetail(other.id, id)).rejects.toMatchObject({ status: 404 });
    await expect(updateNotes(other.id, id, "x")).rejects.toMatchObject({ status: 404 });
    await updateNotes(owner.id, id, "keep me");
    await expect(updateNotes(owner.id, id, undefined)).rejects.toMatchObject({ status: 400 });
    expect((await taskDetail(owner.id, id)).notes).toBe("keep me");
    await expect(taskDetail(owner.id, "not-a-uuid")).rejects.toMatchObject({ status: 404 });
    const d = await taskDetail(owner.id, id);
    expect(JSON.stringify(d)).not.toMatch(/system_prompt|user_prompt_template|review_prompt/);
  });
});

describe("AI adapters (FR-92, NFR-14)", () => {
  it("classifies Anthropic SDK errors into retryable / final with readable messages", () => {
    const h = new Headers();
    const cases: [unknown, boolean, RegExp][] = [
      [new Anthropic.RateLimitError(429, undefined, "rate", h), true, /rate limited/],
      [new Anthropic.InternalServerError(529, undefined, "overloaded", h), true, /temporary error \(529\)/],
      [new Anthropic.APIConnectionError({ message: "net" }), true, /Couldn't reach/],
      [new Anthropic.APIConnectionTimeoutError(), true, /Couldn't reach/],
      [new Anthropic.BadRequestError(400, undefined, "bad", h), false, /rejected the request \(400\)/],
      [new Anthropic.AuthenticationError(401, undefined, "auth", h), false, /credentials/],
      [new Anthropic.NotFoundError(404, undefined, "model", h), false, /model isn't available/],
      [new Anthropic.APIUserAbortError(), false, /stopped/],
    ];
    for (const [err, retryable, msg] of cases) {
      const c = classifyAnthropicError(err);
      expect(c.retryable, String(err)).toBe(retryable);
      expect(c.message).toMatch(msg);
    }
  });

  const req = (model: string, run = 1): AiRequest => ({
    model,
    effort: "low",
    maxOutputTokens: 1000,
    system: "SECRET SYSTEM PROMPT",
    user: "Task ID: TSK-9",
    run,
    attempt: 1,
  });

  it("mock streams text and token usage, never echoing the system prompt", async () => {
    let streamed = "";
    const r = await mockProvider.stream(req("mock-fast"), (t) => (streamed += t), new AbortController().signal);
    expect(streamed).toBe(r.text);
    expect(r.text).toContain("TSK-9");
    expect(r.text).not.toContain("SECRET SYSTEM PROMPT");
    expect(r.outputTokens).toBeGreaterThan(0);
  });

  it("mock failure modes", async () => {
    const sig = new AbortController().signal;
    await expect(mockProvider.stream(req("mock-fail"), () => {}, sig)).rejects.toMatchObject({ retryable: true });
    await expect(mockProvider.stream(req("mock-error-400"), () => {}, sig)).rejects.toMatchObject({ retryable: false });
    await expect(mockProvider.stream(req("mock-fail-first-run", 1), () => {}, sig)).rejects.toBeInstanceOf(AiCallError);
    await expect(mockProvider.stream(req("mock-fail-first-run", 2), () => {}, sig)).resolves.toMatchObject({ model: "mock-fail-first-run" });
  });

  it("mock honours cancel", async () => {
    const c = new AbortController();
    const p = mockProvider.stream(req("mock-slow-30"), () => {}, c.signal);
    setTimeout(() => c.abort(new Error("cancelled")), 100);
    await expect(p).rejects.toThrow(/cancelled/);
  });
});
