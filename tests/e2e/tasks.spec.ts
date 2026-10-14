import { expect, test, type Page, type Response } from "@playwright/test";
import { E2E_ENV } from "../setup/env";
import { UA, adminAct, adminBrowser, closeAllExcept, device, lastEmail, login, onboard, open, q, type Device } from "./helpers";

// BRD v1.2 section 7H: AC-22..AC-32 in real browsers (mock AI, real server + worker + Postgres + Redis).
test.describe.configure({ mode: "serial" });

const SHOTS = process.env.SHOTS_DIR;
const SYSTEM_SENTINEL = "SYSTEM-PROMPT-SENTINEL-E2E";
let admin: Awaited<ReturnType<typeof adminBrowser>>;
let expert: Device;
let expertEmail = "";
let firstTaskUrl = "";
const captured: { url: string; body: string }[] = [];

async function insertTemplate(name: string, model: string) {
  const r = await q<{ id: number }>(
    `INSERT INTO prompt_templates (name, task_type, system_prompt, user_prompt_template, generation_model, effort, max_output_tokens, review_model, review_prompt)
     VALUES ($1, 'test', $2, 'Task ID: {{task_id}}', $3, 'medium', 4000, 'mock-fast', 'Review {{task_id}}.') RETURNING id`,
    [name, `${SYSTEM_SENTINEL} for ${name}`, model],
  );
  return r[0].id;
}

/** "+ New task" dialog → task page. Returns the task URL. */
async function startTask(page: Page, taskId: string, templateName = "General task – v1") {
  await open(page, "/tasks");
  await page.getByRole("button", { name: "+ New task" }).click();
  await page.fill("#taskId", taskId);
  await page.selectOption("#templateId", { label: templateName });
  await page.getByRole("button", { name: "Start task" }).click();
  await page.waitForURL(/\/tasks\/[0-9a-f-]{36}/);
  return page.url();
}

const status = (page: Page) => page.getByTestId("task-status").locator("[data-status]");

test.beforeAll(async ({ browser }) => {
  admin = await adminBrowser(browser);
  expert = await device(browser, UA.laptopChrome);
  // AC-32: capture every response body the expert's browser receives.
  expert.page.on("response", async (r: Response) => {
    try {
      const type = r.headers()["content-type"] ?? "";
      if (type.includes("event-stream")) return; // streamed separately; checked via the API test below
      if (/json|html|javascript|text/.test(type)) captured.push({ url: r.url(), body: await r.text() });
    } catch {}
  });
  expertEmail = await onboard(admin, expert, browser, "expert");
});
test.afterEach(async () => {
  await closeAllExcept([admin, expert]);
});

test("AC-22: + New task with a valid Task ID creates a QUEUED record at the top of the history", async () => {
  firstTaskUrl = await startTask(expert.page, "TSK-22001");
  // compare on the database's clock (a container VM's clock can drift from the host's)
  const row = (await q<{ status: string; fresh: boolean }>(
    "SELECT status, created_at > now() - interval '1 minute' AS fresh FROM tasks WHERE task_id = 'TSK-22001'",
  ))[0];
  expect(row.fresh).toBe(true);
  // it starts QUEUED (the worker may already have moved it on)
  expect((await q("SELECT count(*)::int n FROM audit_log WHERE event = 'TASK_CREATED'"))[0]).toMatchObject({ n: 1 });
  await open(expert.page, "/tasks");
  await expect(expert.page.getByTestId("task-history").locator("tr").first()).toContainText("TSK-22001");
  // the same Task ID opens the existing record (FR-87)
  const again = await startTask(expert.page, "tsk-22001");
  expect(again.split("?")[0]).toBe(firstTaskUrl.split("?")[0]);
  expect((await q("SELECT count(*)::int n FROM tasks WHERE lower(task_id) = 'tsk-22001'"))[0]).toMatchObject({ n: 1 });
  // bad Task IDs are refused in the dialog
  await open(expert.page, "/tasks");
  await expert.page.getByRole("button", { name: "+ New task" }).click();
  await expert.page.fill("#taskId", "no spaces!");
  await expert.page.getByRole("button", { name: "Start task" }).click();
  await expect(expert.page.getByText("3–64 characters, letters, digits, - and _ only.")).toBeVisible();
  if (SHOTS) await expert.page.screenshot({ path: `${SHOTS}/dialog.png` });
});

test("AC-23: the worker calls the model with the template's model and effort; output streams; ends AWAITING_RESPONSE", async () => {
  const tpl = await insertTemplate("Streaming 6s", "mock-slow-6");
  const url = await startTask(expert.page, "TSK-23001", "Streaming 6s");
  // text appears and grows while streaming
  const draft = expert.page.getByTestId("draft");
  await expect(draft).toContainText("structured draft", { timeout: 10_000 });
  const partial = (await draft.innerText()).length;
  await expect(status(expert.page)).toHaveAttribute("data-status", "GENERATING");
  await expect.poll(async () => (await draft.innerText()).length, { timeout: 10_000 }).toBeGreaterThan(partial);
  await expect(status(expert.page)).toHaveAttribute("data-status", "AWAITING_RESPONSE", { timeout: 20_000 });
  const call = (await q<{ model: string; effort: string; purpose: string; status: string }>(
    "SELECT c.model, c.effort, c.purpose, c.status FROM ai_calls c JOIN tasks t ON t.id = c.task_id WHERE t.task_id = 'TSK-23001'",
  ))[0];
  expect(call).toEqual({ model: "mock-slow-6", effort: "medium", purpose: "GENERATE", status: "OK" });
  void tpl;
  void url;
  if (SHOTS) await expert.page.screenshot({ path: `${SHOTS}/task-awaiting.png`, fullPage: true });
});

test("AC-24: pasting a response runs the review model; review shown beside it; READY", async () => {
  await expert.page.fill("#response", "My response: step 1 … step 5, final answer 42.");
  await expert.page.getByRole("button", { name: "Submit for review" }).click();
  await expect(status(expert.page)).toHaveAttribute("data-status", "READY", { timeout: 20_000 });
  const review = expert.page.getByTestId("review").first();
  await expect(review).toContainText("Review of the expert response");
  await expect(expert.page.getByTestId("reviews")).toContainText("final answer 42");
  if (SHOTS) await expert.page.screenshot({ path: `${SHOTS}/task-ready.png`, fullPage: true });
});

test("AC-25: a 2-minute generation survives a reload: reconnects and shows the result, no timeout", async () => {
  test.setTimeout(240_000);
  await insertTemplate("Two minutes", "mock-slow-120");
  await startTask(expert.page, "TSK-25001", "Two minutes");
  const draft = expert.page.getByTestId("draft");
  await expect(draft).toContainText("structured draft", { timeout: 20_000 });
  await expert.page.waitForTimeout(45_000);
  const before = (await draft.innerText()).length;
  await expert.page.reload({ waitUntil: "load" });
  // after the reload the snapshot restores the text streamed so far, then it keeps growing
  await expect.poll(async () => (await expert.page.getByTestId("draft").innerText()).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(before);
  await expect(status(expert.page)).toHaveAttribute("data-status", "GENERATING");
  await expect(status(expert.page)).toHaveAttribute("data-status", "AWAITING_RESPONSE", { timeout: 150_000 });
  await expect(expert.page.getByTestId("draft")).toContainText("Review this draft carefully");
  await expect(expert.page.getByTestId("task-error")).toHaveCount(0);
  const call = (await q<{ latency_ms: number; status: string }>("SELECT c.latency_ms, c.status FROM ai_calls c JOIN tasks t ON t.id = c.task_id WHERE t.task_id = 'TSK-25001'"))[0];
  expect(call.status).toBe("OK");
  expect(call.latency_ms).toBeGreaterThan(100_000);
});

test("AC-28: another expert opening this task's URL gets a 404 and no data", async ({ browser }) => {
  const other = await device(browser, UA.laptopChrome);
  await onboard(admin, other, browser, "other");
  const res = await other.page.goto(firstTaskUrl);
  expect(res?.status()).toBe(404);
  await expect(other.page.locator("body")).not.toContainText("TSK-22001");
  const api = await other.page.request.get(firstTaskUrl.replace("/tasks/", "/api/tasks/"));
  expect(api.status()).toBe(404);
  expect(await api.text()).not.toContain("TSK-22001");
});

test("AC-31: provider errors → 3 retries → FAILED with a readable message; Retry works; failures don't count", async () => {
  await insertTemplate("Flaky", "mock-fail-first-run");
  const usedBefore = (await (await expert.page.request.get("/api/tasks")).json()).limits.usedToday;
  await startTask(expert.page, "TSK-31001", "Flaky");
  await expect(status(expert.page)).toHaveAttribute("data-status", "FAILED", { timeout: 30_000 });
  await expect(expert.page.getByRole("alert").first()).toContainText("The AI service had a temporary error (500). Tried 4 times.");
  const calls = await q<{ status: string }>("SELECT c.status FROM ai_calls c JOIN tasks t ON t.id = c.task_id WHERE t.task_id = 'TSK-31001'");
  expect(calls.map((c) => c.status)).toEqual(["ERROR", "ERROR", "ERROR", "ERROR"]);
  expect((await (await expert.page.request.get("/api/tasks")).json()).limits.usedToday).toBe(usedBefore);
  if (SHOTS) await expert.page.screenshot({ path: `${SHOTS}/task-failed.png`, fullPage: true });
  await expert.page.getByRole("button", { name: "Retry" }).click();
  await expect(status(expert.page)).toHaveAttribute("data-status", "AWAITING_RESPONSE", { timeout: 20_000 });
});

test("AC-29: every AI call is logged with model, effort, tokens, cost, latency and status", async () => {
  const rows = await q<{ model: string; effort: string; input_tokens: number; output_tokens: number; cost_estimate: string; latency_ms: number; status: string }>(
    "SELECT model, effort, input_tokens, output_tokens, cost_estimate, latency_ms, status FROM ai_calls",
  );
  expect(rows.length).toBeGreaterThanOrEqual(8);
  for (const r of rows) {
    expect(r.model).toBeTruthy();
    expect(["low", "medium", "high"]).toContain(r.effort);
    expect(r.latency_ms).toBeGreaterThanOrEqual(0);
    expect(["OK", "ERROR", "CANCELLED", "REFUSED"]).toContain(r.status);
    if (r.status === "OK") {
      expect(r.input_tokens).toBeGreaterThan(0);
      expect(r.output_tokens).toBeGreaterThan(0);
      expect(Number(r.cost_estimate)).toBeGreaterThan(0);
    }
  }
  await open(admin.page, "/admin?tab=ai");
  await expect(admin.page.getByRole("heading", { name: "By model" })).toBeVisible();
  await expect(admin.page.locator("table").filter({ hasText: "mock-slow-120" })).toBeVisible();
  if (SHOTS) await admin.page.screenshot({ path: `${SHOTS}/admin-ai-usage.png`, fullPage: true });
});

test("AC-30: editing a template stores a new version; existing tasks keep theirs", async () => {
  await open(admin.page, "/admin?tab=templates");
  const card = admin.page.locator("article", { hasText: "General task – v1" });
  await card.getByText(/^Edit \(saves version 2\)/).click();
  await card.locator('textarea[name="systemPrompt"]').fill("Updated system prompt for v2.");
  await card.locator("input[name=note]").fill("Clearer instructions");
  await card.getByRole("button", { name: "Save new version" }).click();
  await expect(card.getByText(/Saved “General task – v1” as version 2/)).toBeVisible();
  if (SHOTS) await admin.page.screenshot({ path: `${SHOTS}/admin-templates.png`, fullPage: true });
  expect((await q("SELECT template_version FROM tasks WHERE task_id = 'TSK-22001'"))[0]).toEqual({ template_version: 1 });
  await open(expert.page, firstTaskUrl);
  await expect(expert.page.getByText("General task – v1 · template v1")).toBeVisible();
  const next = await startTask(expert.page, "TSK-30001");
  await expect(expert.page.getByText("template v2")).toBeVisible();
  void next;
  expect((await q("SELECT count(*)::int n FROM audit_log WHERE event = 'TEMPLATE_CHANGED'"))[0]).toMatchObject({ n: 1 });
});

test("AC-26: at the daily limit a new task is refused with a clear message; no AI call", async () => {
  await open(admin.page, "/admin?tab=ai");
  const form = admin.page.locator("form", { has: admin.page.locator("input[name=email]") });
  await form.locator("input[name=email]").fill(expertEmail);
  await form.locator("input[name=dailyTaskLimit]").fill("1");
  await form.locator("input[name=note]").fill("Trial limit");
  await form.getByRole("button", { name: "Set" }).click();
  await expect(form.getByText(`${expertEmail}: 1 tasks/day.`)).toBeVisible();
  const calls = (await q<{ n: number }>("SELECT count(*)::int n FROM ai_calls"))[0].n;
  await open(expert.page, "/tasks");
  await expert.page.getByRole("button", { name: "+ New task" }).click();
  await expert.page.fill("#taskId", "TSK-26001");
  await expert.page.getByRole("button", { name: "Start task" }).click();
  await expect(expert.page.getByRole("alert").filter({ hasText: "You've reached your daily limit of 1 task." })).toBeVisible();
  expect((await q<{ n: number }>("SELECT count(*)::int n FROM ai_calls"))[0].n).toBe(calls);
  expect((await q("SELECT count(*)::int n FROM tasks WHERE task_id = 'TSK-26001'"))[0]).toEqual({ n: 0 });
  // back to the default for the remaining tests
  await form.locator("input[name=email]").fill(expertEmail);
  await form.locator("input[name=dailyTaskLimit]").fill("");
  await form.locator("input[name=note]").fill("Trial over");
  await form.getByRole("button", { name: "Set" }).click();
  await expect(form.getByText("back on the default")).toBeVisible();
});

test("AC-27: at 100% of the monthly budget new tasks are refused, admin alerted, no AI call", async () => {
  await open(admin.page, "/admin?tab=ai");
  const form = admin.page.locator("form", { has: admin.page.locator("input[name=monthlyBudget]") });
  await form.locator("input[name=monthlyBudget]").fill("0.01");
  await form.locator("input[name=note]").fill("Test the cap");
  await form.getByRole("button", { name: "Save limits" }).click();
  await expect(form.getByText(/^✓ Saved/)).toBeVisible();
  const calls = (await q<{ n: number }>("SELECT count(*)::int n FROM ai_calls"))[0].n;
  await open(expert.page, "/tasks");
  await expert.page.getByRole("button", { name: "+ New task" }).click();
  await expert.page.fill("#taskId", "TSK-27001");
  await expert.page.getByRole("button", { name: "Start task" }).click();
  await expect(expert.page.getByRole("alert").filter({ hasText: "The monthly AI budget has been reached" })).toBeVisible();
  expect((await q<{ n: number }>("SELECT count(*)::int n FROM ai_calls"))[0].n).toBe(calls);
  await open(admin.page, "/admin");
  await expect(admin.page.getByRole("alert").filter({ hasText: "New tasks are refused" })).toBeVisible();
  expect((await lastEmail(admin.email, "NOTICE"))?.subject).toMatch(/budget reached/);
  if (SHOTS) await admin.page.screenshot({ path: `${SHOTS}/admin-budget-banner.png` });
  await open(admin.page, "/admin?tab=ai");
  await form.locator("input[name=monthlyBudget]").fill("100");
  await form.locator("input[name=note]").fill("Restore");
  await form.getByRole("button", { name: "Save limits" }).click();
  await expect(form.getByText(/^✓ Saved/)).toBeVisible();
});

test("FR-91: a lock closes the open task page; the running job still finishes and saves", async ({ browser }) => {
  await insertTemplate("Six seconds", "mock-slow-6");
  const laptop = await device(browser, UA.laptopChrome);
  const email = await onboard(admin, laptop, browser, "locktask");
  await startTask(laptop.page, "TSK-91001", "Six seconds");
  await expect(laptop.page.getByTestId("draft")).toContainText("structured draft", { timeout: 10_000 });
  const tablet = await device(browser, UA.tablet);
  expect(await login(tablet.page, email)).toBe("locked");
  await laptop.page.waitForURL((u) => u.pathname === "/locked", { timeout: 5000 });
  await expect
    .poll(async () => (await q<{ status: string }>("SELECT status FROM tasks WHERE task_id = 'TSK-91001'"))[0].status, { timeout: 15_000 })
    .toBe("AWAITING_RESPONSE");
});

test("AC-32: no provider API key or raw system prompt in any page or API response", async () => {
  await insertTemplate("Sentinel", "mock-fast");
  await startTask(expert.page, "TSK-32001", "Sentinel");
  await expect(status(expert.page)).toHaveAttribute("data-status", "AWAITING_RESPONSE", { timeout: 20_000 });
  await expert.page.fill("#response", "Response for the sentinel task.");
  await expert.page.getByRole("button", { name: "Submit for review" }).click();
  await expect(status(expert.page)).toHaveAttribute("data-status", "READY", { timeout: 20_000 });
  await open(expert.page, "/tasks");
  await open(expert.page, "/privacy");
  // the task event stream too
  const id = expert.page.url();
  void id;
  const taskId = (await q<{ id: string }>("SELECT id FROM tasks WHERE task_id = 'TSK-32001'"))[0].id;
  const sse = await expert.page.evaluate(async (tid) => {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 1500);
    let text = "";
    try {
      const res = await fetch(`/api/tasks/${tid}/events`, { signal: ctrl.signal });
      const reader = res.body!.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
    } catch {}
    return text;
  }, taskId);
  captured.push({ url: "sse", body: sse });

  expect(captured.length).toBeGreaterThan(30);
  const key = E2E_ENV.ANTHROPIC_API_KEY;
  const leaks = captured.filter((c) => c.body.includes(key) || c.body.includes(SYSTEM_SENTINEL));
  expect(leaks.map((l) => l.url)).toEqual([]);
  expect(sse).toContain("snapshot");
});

test("unchanged: privacy notice names the AI providers (NFR-15)", async () => {
  await open(expert.page, "/privacy");
  await expect(expert.page.getByRole("heading", { name: "AI providers in the task workspace" })).toBeVisible();
  await expect(expert.page.locator("body")).toContainText("Anthropic");
  await expect(expert.page.locator("body")).toContainText("paid API plans only");
});

void adminAct;
