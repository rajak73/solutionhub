import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BASE, Device, PASSWORD, bootstrapAdmin, db, lastEmail, provisionUser } from "../helpers/http";
import { INTEGRATION_ENV } from "../setup/env";

// Phase 6 (BRD 7H): every new endpoint against the real server + worker + Postgres + Redis, mock AI.
let admin: Device;
let expert: Device;
const seen: string[] = []; // every response body, for the AC-32 leak check
const SYSTEM_SENTINEL = "SYSTEM-PROMPT-SENTINEL-7H";

async function api(d: Device, method: string, path: string, body?: unknown) {
  const r = await d.req(method, path, body);
  seen.push(r.text);
  return r;
}

async function waitFor(d: Device, id: string, statuses: string[], timeoutMs = 20_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const r = await api(d, "GET", `/api/tasks/${id}`);
    if (statuses.includes(r.json.status)) return r.json;
    if (Date.now() > until) throw new Error(`task ${id} stuck in ${r.json.status}`);
    await new Promise((res) => setTimeout(res, 150));
  }
}

async function template(name: string, generationModel: string, extra: Record<string, unknown> = {}) {
  const r = await api(admin, "POST", "/api/admin/prompt-templates", {
    name,
    taskType: "test",
    systemPrompt: `${SYSTEM_SENTINEL} You are a helpful expert assistant.`,
    userPromptTemplate: "Task ID: {{task_id}}\nWrite a draft for {{expert_name}}.",
    generationModel,
    effort: "medium",
    maxOutputTokens: 4000,
    reviewModel: "mock-fast",
    reviewPrompt: "Review the expert response for {{task_id}}.",
    note: "test template",
    ...extra,
  });
  expect(r.status).toBe(201);
  return r.json as { id: number; family_id: number; version: number };
}

async function newTask(d: Device, templateId: number, taskId = `T-${Math.random().toString(36).slice(2, 10)}`) {
  const r = await api(d, "POST", "/api/tasks", { taskId, templateId });
  return { ...r, taskId };
}

let fast: { id: number; family_id: number };
beforeAll(async () => {
  admin = await bootstrapAdmin();
  expert = new Device();
  await provisionUser(admin, expert, "expert");
  fast = await template("Fast mock", "mock-fast");
});
afterAll(async () => {
  await db.end();
});

describe("templates for experts (FR-81/82)", () => {
  it("GET /api/task-templates lists active templates without prompts", async () => {
    const r = await api(expert, "GET", "/api/task-templates");
    expect(r.status).toBe(200);
    const names = (r.json.templates as { name: string }[]).map((t) => t.name);
    expect(names).toContain("General task – v1"); // seed
    expect(names).toContain("Fast mock");
    expect(Object.keys(r.json.templates[0]).sort()).toEqual(["id", "name", "task_type", "version"]);
  });
  it("needs a session", async () => {
    expect((await new Device().get("/api/task-templates")).status).toBe(401);
    expect((await new Device().get("/api/tasks")).status).toBe(401);
  });
});

describe("POST /api/tasks (AC-22, FR-81, FR-87)", () => {
  it("creates QUEUED, tops the history, and the same Task ID opens the existing record", async () => {
    const t = await newTask(expert, fast.id, "TSK-1001");
    expect(t.status).toBe(201);
    expect(t.json.existing).toBe(false);
    const list = await api(expert, "GET", "/api/tasks");
    expect(list.json.tasks[0]).toMatchObject({ id: t.json.id, task_id: "TSK-1001", template_name: "Fast mock" });
    expect(["QUEUED", "GENERATING", "AWAITING_RESPONSE"]).toContain(list.json.tasks[0].status);

    const again = await newTask(expert, fast.id, "tsk-1001"); // case-insensitive
    expect(again.status).toBe(200);
    expect(again.json).toEqual({ id: t.json.id, existing: true });
    const search = await api(expert, "GET", "/api/tasks?q=1001");
    expect(search.json.total).toBe(1);
  });
  it("validates the Task ID and template", async () => {
    for (const bad of ["ab", "has space", "x".repeat(65), "bad!char"]) {
      const r = await newTask(expert, fast.id, bad);
      expect(r.status).toBe(400);
      expect(r.json.fields.taskId).toMatch(/3–64/);
    }
    expect((await newTask(expert, 999999)).json.fields.templateId).toBeTruthy();
  });
  it("keeps the brief and shows it on the task; refuses one over 50,000 characters", async () => {
    const r = await api(expert, "POST", "/api/tasks", { taskId: "TSK-BRIEF-1", templateId: fast.id, brief: "  Find x if 2x + 3 = 11.\r\n  " });
    expect(r.status).toBe(201);
    expect((await api(expert, "GET", `/api/tasks/${r.json.id}`)).json.brief).toBe("Find x if 2x + 3 = 11.");
    const long = await api(expert, "POST", "/api/tasks", { taskId: "TSK-BRIEF-2", templateId: fast.id, brief: "x".repeat(50_001) });
    expect(long.status).toBe(400);
    expect(long.json.fields.brief).toMatch(/50,000/);
  });
});

describe("generation → response → review (AC-23, AC-24, FR-83..85)", () => {
  it("streams to AWAITING_RESPONSE with the template's model + effort, then reviews to READY", async () => {
    const t = await newTask(expert, fast.id);
    const done = await waitFor(expert, t.json.id, ["AWAITING_RESPONSE"]);
    expect(done.generatedOutput).toContain(t.taskId);
    expect(done.generations[0]).toMatchObject({ version: 1, status: "DONE", model: "mock-fast", effort: "medium" });
    const call = (await db.query("SELECT * FROM ai_calls WHERE task_id = $1", [t.json.id])).rows[0];
    expect(call).toMatchObject({ purpose: "GENERATE", model: "mock-fast", effort: "medium", status: "OK", provider: "mock" });
    expect(call.input_tokens).toBeGreaterThan(0);
    expect(call.output_tokens).toBeGreaterThan(0);
    expect(Number(call.cost_estimate)).toBeGreaterThan(0);

    expect((await api(expert, "POST", `/api/tasks/${t.json.id}/responses`, { pastedText: "" })).status).toBe(400);
    expect((await api(expert, "POST", `/api/tasks/${t.json.id}/responses`, { pastedText: "x".repeat(100_001) })).status).toBe(400);
    expect((await api(expert, "POST", `/api/tasks/${t.json.id}/responses`, { pastedText: "My answer, step by step." })).status).toBe(202);
    const ready = await waitFor(expert, t.json.id, ["READY"]);
    expect(ready.responses[0]).toMatchObject({ text: "My answer, step by step.", status: "DONE" });
    expect(ready.responses[0].review).toMatch(/Review of the expert response/);

    // a revised response creates a second review; both kept
    await api(expert, "POST", `/api/tasks/${t.json.id}/responses`, { pastedText: "Revised answer." });
    const twice = await waitFor(expert, t.json.id, ["READY"]);
    expect(twice.responses).toHaveLength(2);
    expect((await db.query("SELECT purpose, count(*)::int n FROM ai_calls WHERE task_id = $1 GROUP BY 1 ORDER BY 1", [t.json.id])).rows).toEqual([
      { purpose: "GENERATE", n: 1 },
      { purpose: "REVIEW", n: 2 },
    ]);
  });

  it("notes save (FR-86)", async () => {
    const t = await newTask(expert, fast.id);
    expect((await api(expert, "PATCH", `/api/tasks/${t.json.id}`, { notes: "check units" })).status).toBe(200);
    expect((await api(expert, "GET", `/api/tasks/${t.json.id}`)).json.notes).toBe("check units");
    // A PATCH without notes is refused instead of wiping them.
    expect((await api(expert, "PATCH", `/api/tasks/${t.json.id}`, {})).status).toBe(400);
    expect((await api(expert, "GET", `/api/tasks/${t.json.id}`)).json.notes).toBe("check units");
  });
});

describe("GET /api/tasks/{id}/events (SSE, AC-25)", () => {
  it("sends a snapshot, then deltas that rebuild the exact output, then the final status", async () => {
    const slow = await template("Slow 3s", "mock-slow-3");
    const t = await newTask(expert, slow.id);
    const ctrl = new AbortController();
    const res = await fetch(`${BASE}/api/tasks/${t.json.id}/events`, {
      headers: { cookie: [...expert.jar].map(([k, v]) => `${k}=${v}`).join("; "), "x-test-client-ip": expert.ip },
      signal: ctrl.signal,
    });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    let buf = "";
    let text = "";
    const types = new Set<string>();
    let finalStatus = "";
    while (!finalStatus) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += new TextDecoder().decode(value);
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (.+)$/m.exec(chunk)?.[1];
        const data = /^data: (.+)$/m.exec(chunk)?.[1];
        if (!ev || !data) continue;
        types.add(ev);
        const d = JSON.parse(data);
        if (ev === "snapshot") text = d.live?.text ?? "";
        if (ev === "reset") text = "";
        if (ev === "delta" && d.o === text.length) text += d.t;
        if (ev === "status" && ["AWAITING_RESPONSE", "FAILED"].includes(d.status)) finalStatus = d.status;
      }
    }
    ctrl.abort();
    expect(finalStatus).toBe("AWAITING_RESPONSE");
    // "reset" only arrives when the stream opened before the worker started; the snapshot covers the rest
    types.delete("reset");
    expect(types).toEqual(new Set(["snapshot", "delta", "status"]));
    const detail = await api(expert, "GET", `/api/tasks/${t.json.id}`);
    expect(text).toBe(detail.json.generatedOutput);
  });

  it("reconnecting mid-stream gets the text so far in the snapshot", async () => {
    const slow = await template("Slow 4s", "mock-slow-4");
    const t = await newTask(expert, slow.id);
    await new Promise((r) => setTimeout(r, 2200));
    const ctrl = new AbortController();
    const res = await fetch(`${BASE}/api/tasks/${t.json.id}/events`, {
      headers: { cookie: [...expert.jar].map(([k, v]) => `${k}=${v}`).join("; "), "x-test-client-ip": expert.ip },
      signal: ctrl.signal,
    });
    const reader = res.body!.getReader();
    let buf = "";
    while (!buf.includes("event: snapshot")) buf += new TextDecoder().decode((await reader.read()).value);
    ctrl.abort();
    const snap = JSON.parse(/event: snapshot\ndata: (.+)/.exec(buf)![1]);
    expect(snap.status).toBe("GENERATING");
    expect(snap.live.text.length).toBeGreaterThan(20);
    await waitFor(expert, t.json.id, ["AWAITING_RESPONSE"]);
  });
});

describe("regenerate and cancel (FR-86)", () => {
  it("regenerate adds version 2 and keeps version 1", async () => {
    const t = await newTask(expert, fast.id);
    await waitFor(expert, t.json.id, ["AWAITING_RESPONSE"]);
    expect((await api(expert, "POST", `/api/tasks/${t.json.id}/regenerate`)).status).toBe(202);
    const d = await waitFor(expert, t.json.id, ["AWAITING_RESPONSE"]);
    expect(d.currentGeneration).toBe(2);
    expect(d.generations.map((g: { version: number; status: string }) => [g.version, g.status])).toEqual([
      [2, "DONE"],
      [1, "DONE"],
    ]);
  });

  it("cancel stops a running generation; the call is logged as CANCELLED", async () => {
    const slow = await template("Slow 30s", "mock-slow-30");
    const t = await newTask(expert, slow.id);
    await waitFor(expert, t.json.id, ["GENERATING"]);
    await new Promise((r) => setTimeout(r, 500));
    expect((await api(expert, "POST", `/api/tasks/${t.json.id}/cancel`)).status).toBe(202);
    const d = await waitFor(expert, t.json.id, ["CANCELLED"]);
    expect(d.generations[0].status).toBe("CANCELLED");
    await new Promise((r) => setTimeout(r, 1500)); // worker notices within ~0.4 s
    const calls = (await db.query("SELECT status FROM ai_calls WHERE task_id = $1", [t.json.id])).rows;
    expect(calls).toEqual([{ status: "CANCELLED" }]);
    expect((await api(expert, "GET", `/api/tasks/${t.json.id}`)).json.status).toBe("CANCELLED");
    expect((await api(expert, "POST", `/api/tasks/${t.json.id}/cancel`)).status).toBe(409);
  });
});

describe("failures, retries and Retry (AC-31, FR-90, NFR-14)", () => {
  it("retryable errors: 1 try + 3 retries, then FAILED with a readable message; not charged to the daily limit", async () => {
    const fail = await template("Always fails", "mock-fail");
    const before = (await api(expert, "GET", "/api/tasks")).json.limits.usedToday;
    const t = await newTask(expert, fail.id);
    const d = await waitFor(expert, t.json.id, ["FAILED"]);
    expect(d.errorMessage).toBe("The AI service had a temporary error (500). Tried 4 times.");
    expect(d.actions.retry).toBe(true);
    const calls = (await db.query("SELECT status, attempt FROM ai_calls WHERE task_id = $1 ORDER BY id", [t.json.id])).rows;
    expect(calls).toEqual([1, 2, 3, 4].map((a) => ({ status: "ERROR", attempt: a })));
    expect((await api(expert, "GET", "/api/tasks")).json.limits.usedToday).toBe(before);
  });

  it("Retry re-runs the failed generation and can succeed", async () => {
    const flaky = await template("Fails first run", "mock-fail-first-run");
    const t = await newTask(expert, flaky.id);
    await waitFor(expert, t.json.id, ["FAILED"]);
    expect((await api(expert, "POST", `/api/tasks/${t.json.id}/retry`)).status).toBe(202);
    const d = await waitFor(expert, t.json.id, ["AWAITING_RESPONSE"]);
    expect(d.generations).toHaveLength(1);
    expect(d.generations[0].status).toBe("DONE");
  });

  it("non-retryable errors fail at once", async () => {
    const bad = await template("Bad request", "mock-error-400");
    const t = await newTask(expert, bad.id);
    const d = await waitFor(expert, t.json.id, ["FAILED"]);
    expect(d.errorMessage).toMatch(/rejected the request \(400\)/);
    expect((await db.query("SELECT count(*)::int n FROM ai_calls WHERE task_id = $1", [t.json.id])).rows[0].n).toBe(1);
  });
});

describe("ownership (AC-28)", () => {
  it("another expert's task is a 404 everywhere", async () => {
    const t = await newTask(expert, fast.id);
    const other = new Device();
    await provisionUser(admin, other, "other");
    for (const [m, p, b] of [
      ["GET", `/api/tasks/${t.json.id}`],
      ["PATCH", `/api/tasks/${t.json.id}`, { notes: "x" }],
      ["POST", `/api/tasks/${t.json.id}/responses`, { pastedText: "x" }],
      ["POST", `/api/tasks/${t.json.id}/regenerate`],
      ["POST", `/api/tasks/${t.json.id}/cancel`],
      ["POST", `/api/tasks/${t.json.id}/retry`],
      ["GET", `/api/tasks/${t.json.id}/events`],
      ["GET", `/api/tasks/not-a-uuid`],
    ] as const) {
      const r = await api(other, m, p, b);
      expect(r.status, `${m} ${p}`).toBe(404);
      expect(r.text).not.toContain(t.taskId);
    }
    expect((await api(other, "GET", "/api/tasks")).json.total).toBe(0);
  });
});

describe("limits (AC-26, AC-27, FR-88)", () => {
  it("daily limit refuses before any AI call", async () => {
    const d = new Device();
    const u = await provisionUser(admin, d, "limited");
    const userId = (await db.query("SELECT id FROM users WHERE email = $1", [u.email])).rows[0].id;
    expect((await api(admin, "PUT", "/api/admin/usage-limits", { scope: "USER", userId, dailyTaskLimit: 1, note: "trial" })).status).toBe(200);
    expect((await newTask(d, fast.id)).status).toBe(201);
    const calls = (await db.query("SELECT count(*)::int n FROM ai_calls")).rows[0].n;
    const refused = await newTask(d, fast.id);
    expect(refused.status).toBe(429);
    expect(refused.json).toMatchObject({ code: "DAILY_LIMIT" });
    expect(refused.json.error).toMatch(/daily limit of 1 task/);
    await new Promise((r) => setTimeout(r, 1500));
    expect((await db.query("SELECT count(*)::int n FROM ai_calls WHERE user_id = $1", [userId])).rows[0].n).toBe(1);
    void calls;
    expect((await db.query("SELECT count(*)::int n FROM audit_log WHERE event = 'LIMIT_CHANGED' AND user_id = $1", [userId])).rows[0].n).toBe(1);
  });

  it("monthly budget: refused at 100% with an admin alert; no AI call", async () => {
    const callsBefore = (await db.query("SELECT count(*)::int n FROM ai_calls")).rows[0].n;
    expect((await api(admin, "PUT", "/api/admin/usage-limits", { scope: "GLOBAL", monthlyBudget: 0.0001, note: "test cap" })).status).toBe(200);
    const r = await newTask(expert, fast.id);
    expect(r.status).toBe(403);
    expect(r.json.code).toBe("BUDGET_REACHED");
    expect((await db.query("SELECT count(*)::int n FROM ai_calls")).rows[0].n).toBe(callsBefore);
    const adminEmail = (await db.query("SELECT email FROM users WHERE role = 'ADMIN' ORDER BY id LIMIT 1")).rows[0].email;
    expect((await lastEmail(adminEmail, "NOTICE"))?.subject).toMatch(/budget reached/);
    expect((await db.query("SELECT count(*)::int n FROM audit_log WHERE event = 'AI_BUDGET_ALERT'")).rows[0].n).toBeGreaterThan(0);
    const usage = await api(admin, "GET", "/api/admin/ai-usage");
    expect(usage.json.budget.level).toBe("exhausted");
    await api(admin, "PUT", "/api/admin/usage-limits", { scope: "GLOBAL", monthlyBudget: 100, note: "restore" });
    expect((await newTask(expert, fast.id)).status).toBe(201);
  });
});

describe("admin: templates, usage, limits (AC-30, FR-82, FR-89)", () => {
  it("editing a template saves a new version; existing tasks keep theirs", async () => {
    const tpl = await template("Versioned", "mock-fast");
    const t = await newTask(expert, tpl.id);
    await waitFor(expert, t.json.id, ["AWAITING_RESPONSE"]);
    const put = await api(admin, "PUT", "/api/admin/prompt-templates", {
      familyId: tpl.family_id, name: "Versioned", taskType: "test", systemPrompt: "New system prompt",
      userPromptTemplate: "Task ID: {{task_id}} v2", generationModel: "mock-fast", effort: "high", maxOutputTokens: 4000,
      reviewModel: "mock-fast", reviewPrompt: "Review it.", note: "tighten prompt",
    });
    expect(put.status).toBe(200);
    expect(put.json.version).toBe(2);
    expect((await api(expert, "GET", `/api/tasks/${t.json.id}`)).json.template.version).toBe(1);
    const versions = await api(admin, "GET", `/api/admin/prompt-templates?familyId=${tpl.family_id}`);
    expect(versions.json.versions.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect((await db.query("SELECT count(*)::int n FROM audit_log WHERE event = 'TEMPLATE_CHANGED'")).rows[0].n).toBeGreaterThan(1);
    // stored versions can't be edited in place
    await expect(db.query("UPDATE prompt_templates SET system_prompt = 'x' WHERE id = $1", [tpl.id])).rejects.toThrow(/immutable/);
    // placeholders are checked
    const bad = await api(admin, "POST", "/api/admin/prompt-templates", {
      name: "Bad", taskType: "test", systemPrompt: "{{secret}}", userPromptTemplate: "no placeholder", generationModel: "mock-fast",
      effort: "high", maxOutputTokens: 4000, reviewModel: "mock-fast", reviewPrompt: "r", note: "bad one",
    });
    expect(bad.status).toBe(400);
    expect(bad.json.fields.userPromptTemplate).toMatch(/\{\{task_id\}\}/);
  });

  it("AI usage by expert, model and day; failed calls", async () => {
    const r = await api(admin, "GET", "/api/admin/ai-usage?days=7");
    expect(r.status).toBe(200);
    expect(r.json.byDay.length).toBeGreaterThan(0);
    expect(r.json.byModel.some((m: { model: string }) => m.model === "mock-fast")).toBe(true);
    expect(r.json.byExpert.length).toBeGreaterThan(0);
    expect(r.json.failed.some((f: { status: string }) => f.status === "ERROR")).toBe(true);
  });

  it("experts can't reach admin AI endpoints", async () => {
    expect((await api(expert, "GET", "/api/admin/ai-usage")).status).toBe(403);
    expect((await api(expert, "GET", "/api/admin/prompt-templates")).status).toBe(403);
    expect((await api(expert, "PUT", "/api/admin/usage-limits", { scope: "GLOBAL", monthlyBudget: 1, note: "nope" })).status).toBe(403);
  });
});

describe("FR-91: a lock closes open task pages; the job still finishes", () => {
  it("force_logout on the task stream, generation saved anyway", async () => {
    const d = new Device();
    const u = await provisionUser(admin, d, "locked-task");
    const slow = await template("Slow 3s b", "mock-slow-3");
    const t = await newTask(d, slow.id);
    const ctrl = new AbortController();
    const res = await fetch(`${BASE}/api/tasks/${t.json.id}/events`, {
      headers: { cookie: [...d.jar].map(([k, v]) => `${k}=${v}`).join("; "), "x-test-client-ip": d.ip },
      signal: ctrl.signal,
    });
    const reader = res.body!.getReader();
    const tablet = new Device(undefined, "Mozilla/5.0 (iPad) Safari", "8".repeat(64));
    expect((await tablet.login(u.email, PASSWORD)).status).toBe(423);
    let buf = "";
    while (!buf.includes("force_logout")) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += new TextDecoder().decode(value);
    }
    ctrl.abort();
    expect(buf).toMatch(/event: force_logout/);
    await new Promise((r) => setTimeout(r, 4000));
    const row = (await db.query("SELECT status, generated_output FROM tasks WHERE id = $1", [t.json.id])).rows[0];
    expect(row.status).toBe("AWAITING_RESPONSE");
    expect(row.generated_output).toBeTruthy();
  });
});

describe("AC-32: no provider key or system prompt in any response", () => {
  it("checked across every response in this file", () => {
    expect(seen.length).toBeGreaterThan(50);
    const key = INTEGRATION_ENV.ANTHROPIC_API_KEY;
    // admin template responses legitimately contain the prompt; only expert-facing ones are checked
    const leaks = seen.filter((s) => s.includes(key));
    expect(leaks).toEqual([]);
  });
  it("expert-facing responses never contain the system prompt", async () => {
    const expertBodies: string[] = [];
    for (const path of ["/api/tasks", "/api/task-templates"]) expertBodies.push((await expert.get(path)).text);
    const ids = (await db.query("SELECT t.id FROM tasks t JOIN users u ON u.id = t.user_id WHERE u.email LIKE 'expert.%'")).rows.map((r) => r.id);
    for (const id of ids) expertBodies.push((await expert.get(`/api/tasks/${id}`)).text);
    expect(expertBodies.length).toBeGreaterThan(5);
    for (const b of expertBodies) expect(b).not.toContain(SYSTEM_SENTINEL);
  });
});
