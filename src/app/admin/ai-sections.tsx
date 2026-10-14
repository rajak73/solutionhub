import { saveTemplate, setGlobalLimits, setUserLimit } from "@/app/actions/admin";
import { aiUsage, workerHealth } from "@/lib/tasks/admin-ai";
import { budgetStatus } from "@/lib/tasks/limits";
import { GENERATION_PLACEHOLDERS, listTemplatesForAdmin, templateVersions, type TemplateRow } from "@/lib/tasks/templates";
import { config } from "@/lib/config";
import { ActionForm } from "./action-form";

const input = "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-gold";
const area = `${input} font-mono text-[13px] leading-relaxed`;
const MODEL_SUGGESTIONS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-1", "claude-opus-5"];

// ---------- budget banner (FR-88: admin alerted at 80%, tasks refused at 100%) ----------

export async function BudgetBanner() {
  const b = await budgetStatus();
  if (b.level === "ok") return null;
  const pct = Math.round(b.ratio * 100);
  return (
    <div
      role="alert"
      className={`mt-6 rounded-xl border p-4 text-sm font-medium ${b.level === "exhausted" ? "border-danger/40 bg-danger-soft text-danger" : "border-gold/40 bg-gold-soft"}`}
    >
      {b.level === "exhausted" ? "⛔" : "⚠️"} AI budget {b.month}: {b.spent.toFixed(2)} of {b.budget.toFixed(2)} {b.currency} used ({pct}%).{" "}
      {b.level === "exhausted" ? "New tasks are refused until next month or until you raise the budget." : "New tasks will be refused at 100%."}{" "}
      <a href="/admin?tab=ai" className="underline">
        AI usage →
      </a>
    </div>
  );
}

export async function WorkerHealthCard() {
  const w = await workerHealth();
  return (
    <div className={`rounded-xl border p-4 text-sm ${w.alive ? "border-border bg-card" : "border-danger/40 bg-danger-soft text-danger"}`}>
      <strong>AI worker:</strong> {w.alive ? `running (last seen ${Math.round((w.lastSeenMs ?? 0) / 1000)} s ago)` : "not running. Tasks will wait in the queue."}
      {w.counts && (
        <span className="text-muted">
          {" "}
          · queue: {w.counts.waiting ?? 0} waiting, {w.counts.active ?? 0} running, {w.counts.delayed ?? 0} retrying
        </span>
      )}
      {config.ai.mock && <span className="ml-2 rounded bg-gold-soft px-1.5 py-0.5 text-xs font-bold text-gold">MOCK AI</span>}
    </div>
  );
}

// ---------- prompt templates (FR-82, AC-30) ----------

function TemplateFields({ t }: { t?: Partial<TemplateRow> }) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {t?.family_id && <input type="hidden" name="familyId" value={t.family_id} />}
      <label className="block text-sm font-medium">
        Name
        <input name="name" required defaultValue={t?.name} className={`mt-1 ${input}`} />
      </label>
      <label className="block text-sm font-medium">
        Task type
        <input name="taskType" defaultValue={t?.task_type ?? "general"} className={`mt-1 ${input}`} />
      </label>
      <label className="block text-sm font-medium md:col-span-2">
        System prompt <span className="font-normal text-muted">(server only; never sent to the browser)</span>
        <textarea name="systemPrompt" required rows={6} defaultValue={t?.system_prompt} className={`mt-1 ${area}`} />
      </label>
      <label className="block text-sm font-medium md:col-span-2">
        User prompt <span className="font-normal text-muted">must contain {"{{task_id}}"}; also {GENERATION_PLACEHOLDERS.filter((p) => p !== "task_id").map((p) => `{{${p}}}`).join(", ")}</span>
        <textarea name="userPromptTemplate" required rows={4} defaultValue={t?.user_prompt_template ?? "Task ID: {{task_id}}\n\n"} className={`mt-1 ${area}`} />
      </label>
      <label className="block text-sm font-medium">
        Generation model
        <input name="generationModel" required list="model-suggestions" defaultValue={t?.generation_model ?? config.ai.defaults.generationModel} className={`mt-1 ${input} font-mono`} />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block text-sm font-medium">
          Effort
          <select name="effort" defaultValue={t?.effort ?? config.ai.defaults.effort} className={`mt-1 ${input}`}>
            <option value="low">low</option>
            <option value="medium">medium</option>
            <option value="high">high</option>
          </select>
        </label>
        <label className="block text-sm font-medium">
          Max output tokens
          <input name="maxOutputTokens" type="number" min={256} max={128000} required defaultValue={t?.max_output_tokens ?? config.ai.defaults.maxOutputTokens} className={`mt-1 ${input}`} />
        </label>
      </div>
      <label className="block text-sm font-medium">
        Review model
        <input name="reviewModel" required list="model-suggestions" defaultValue={t?.review_model ?? config.ai.defaults.reviewModel} className={`mt-1 ${input} font-mono`} />
      </label>
      <label className="flex items-center gap-2 self-end pb-2 text-sm font-medium">
        <input type="checkbox" name="isActive" defaultChecked={t?.is_active ?? true} /> Active (shown in “+ New task”)
      </label>
      <label className="block text-sm font-medium md:col-span-2">
        Review prompt <span className="font-normal text-muted">(the reviewer also gets the AI draft and the expert&apos;s response)</span>
        <textarea name="reviewPrompt" required rows={4} defaultValue={t?.review_prompt} className={`mt-1 ${area}`} />
      </label>
    </div>
  );
}

export async function Templates() {
  const templates = await listTemplatesForAdmin();
  const history = await Promise.all(templates.map((t) => templateVersions(t.family_id)));
  return (
    <div className="space-y-8">
      <datalist id="model-suggestions">
        {MODEL_SUGGESTIONS.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <p className="text-sm text-muted">
        Saving changes creates a new version. Tasks keep the version they started with. Model IDs come from the template, never from code.
      </p>
      {templates.map((t, i) => (
        <article key={t.family_id} className="rounded-2xl border-2 border-foreground bg-card p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold">
                {t.name} <span className="text-sm font-normal text-muted">v{t.version}</span>
              </h2>
              <p className="text-sm text-muted">
                {t.generation_model} · effort {t.effort} · review {t.review_model} · {t.task_count} task{t.task_count === 1 ? "" : "s"}
              </p>
            </div>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${t.is_active ? "bg-mint-soft text-mint" : "bg-subtle text-muted"}`}>
              {t.is_active ? "ACTIVE" : "INACTIVE"}
            </span>
          </div>
          <details className="mt-4">
            <summary className="cursor-pointer text-sm font-semibold">Edit (saves version {t.version + 1})</summary>
            <ActionForm action={saveTemplate} submitLabel="Save new version" className="mt-4" notePlaceholder="What changed and why (required)">
              <TemplateFields t={t} />
            </ActionForm>
          </details>
          {history[i].length > 1 && (
            <details className="mt-3">
              <summary className="cursor-pointer text-sm font-semibold">Version history ({history[i].length})</summary>
              <ul className="mt-2 space-y-1 text-sm text-muted">
                {history[i].map((v) => (
                  <li key={v.id}>
                    v{v.version} · {v.generation_model} / {v.effort} · {v.creator ?? "seed"} ·{" "}
                    {v.updated_at.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </article>
      ))}
      <section className="rounded-2xl border border-border bg-card p-5 sm:p-6">
        <h2 className="text-lg font-semibold">New template</h2>
        <ActionForm action={saveTemplate} submitLabel="Create template" className="mt-4" notePlaceholder="Why this template (required)">
          <TemplateFields />
        </ActionForm>
      </section>
    </div>
  );
}

// ---------- AI usage + limits (FR-88, FR-89) ----------

export async function AiUsage() {
  const u = await aiUsage(30);
  const pct = Math.round(u.budget.ratio * 100);
  const money = (n: number) => `${n.toFixed(2)} ${u.currency}`;
  return (
    <div className="space-y-8">
      <div className="grid gap-4 md:grid-cols-3">
        <div className="rounded-2xl border-2 border-foreground bg-gold-soft p-5">
          <p className="text-sm font-medium text-foreground/70">Spent this month ({u.budget.month})</p>
          <p className="mt-1 text-3xl font-bold tabular-nums">{money(u.budget.spent)}</p>
          <p className="text-sm text-muted">
            of {money(u.budget.budget)} · {pct}%
          </p>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-card">
            <div className={`h-full ${pct >= 100 ? "bg-danger" : pct >= 80 ? "bg-gold" : "bg-mint"}`} style={{ width: `${Math.min(pct, 100)}%` }} />
          </div>
        </div>
        <div className="rounded-2xl border-2 border-foreground bg-sky-soft p-5">
          <p className="text-sm font-medium text-foreground/70">AI calls (30 days)</p>
          <p className="mt-1 text-3xl font-bold tabular-nums">{u.totals.calls}</p>
          <p className="text-sm text-muted">{money(u.totals.cost)} estimated</p>
        </div>
        <div className="rounded-2xl border-2 border-foreground bg-violet-soft p-5">
          <p className="text-sm font-medium text-foreground/70">Daily task limit (default)</p>
          <p className="mt-1 text-3xl font-bold tabular-nums">{u.limits.dailyTaskLimit}</p>
          <p className="text-sm text-muted">{u.overrides.length} expert override{u.overrides.length === 1 ? "" : "s"}</p>
        </div>
      </div>

      <section className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-2xl border border-border bg-card p-5">
          <h2 className="font-semibold">Global limits</h2>
          <ActionForm action={setGlobalLimits} submitLabel="Save limits" className="mt-4">
            <div className="grid grid-cols-3 gap-2">
              <label className="text-sm font-medium">
                Tasks/day
                <input name="dailyTaskLimit" type="number" min={0} defaultValue={u.limits.dailyTaskLimit} className={`mt-1 ${input}`} />
              </label>
              <label className="text-sm font-medium">
                Monthly budget
                <input name="monthlyBudget" type="number" min={0} step="0.01" defaultValue={u.limits.monthlyBudget} className={`mt-1 ${input}`} />
              </label>
              <label className="text-sm font-medium">
                Currency
                <select name="currency" defaultValue={u.limits.currency} className={`mt-1 ${input}`}>
                  <option>USD</option>
                  <option>INR</option>
                </select>
              </label>
            </div>
          </ActionForm>
        </div>
        <div className="rounded-2xl border border-border bg-card p-5">
          <h2 className="font-semibold">Per-expert daily limit</h2>
          <ActionForm action={setUserLimit} submitLabel="Set" className="mt-4">
            <div className="grid grid-cols-3 gap-2">
              <label className="col-span-2 text-sm font-medium">
                Expert email
                <input name="email" type="email" required className={`mt-1 ${input}`} />
              </label>
              <label className="text-sm font-medium">
                Tasks/day
                <input name="dailyTaskLimit" type="number" min={0} placeholder="default" className={`mt-1 ${input}`} />
              </label>
            </div>
          </ActionForm>
          {u.overrides.length > 0 && (
            <ul className="mt-3 text-sm text-muted">
              {u.overrides.map((o) => (
                <li key={o.user_id}>
                  {o.email}: {o.daily_task_limit}/day
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <UsageTable title="By expert (30 days)" head={["Expert", "Tasks", "Calls", "Input tokens", "Output tokens", "Cost"]}
        rows={u.byExpert.map((r) => [r.email, r.tasks, r.calls, r.input_tokens, r.output_tokens, money(r.cost)])} />
      <UsageTable title="By model" head={["Model", "Purpose", "Calls", "Input tokens", "Output tokens", "Avg latency", "Cost"]}
        rows={u.byModel.map((r) => [r.model, r.purpose, r.calls, r.input_tokens, r.output_tokens, `${(r.avg_latency_ms / 1000).toFixed(1)} s`, money(r.cost)])} />
      <UsageTable title="By day" head={["Day", "Calls", "Failed", "Input tokens", "Output tokens", "Cost"]}
        rows={u.byDay.map((r) => [r.day, r.calls, r.failed, r.input_tokens, r.output_tokens, money(r.cost)])} />
      <UsageTable title="Recent failed calls" head={["When", "Expert", "Model", "Purpose", "Status", "Error", "Attempt"]}
        rows={u.failed.map((r) => [r.created_at.toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" }), r.email ?? "—", r.model, r.purpose, r.status, r.error_code ?? "", r.attempt])} />
      <p className="text-xs text-muted">Costs are estimates from token counts × list prices (USD, converted at {config.ai.usdToInr} INR/USD when the budget is in INR).</p>
    </div>
  );
}

function UsageTable({ title, head, rows }: { title: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <section>
      <h2 className="text-lg font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="mt-2 rounded-xl border border-dashed border-border p-5 text-center text-sm text-muted">No data yet.</p>
      ) : (
        <div className="mt-2 overflow-x-auto rounded-xl border border-border">
          <table className="w-full text-left text-sm">
            <thead className="bg-subtle text-xs text-muted uppercase">
              <tr>
                {head.map((h) => (
                  <th key={h} className="px-3 py-2 font-semibold whitespace-nowrap">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-t border-border">
                  {r.map((c, j) => (
                    <td key={j} className="px-3 py-2 whitespace-nowrap tabular-nums">
                      {typeof c === "number" ? c.toLocaleString("en-IN") : c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
