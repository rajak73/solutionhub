"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Field, FormAlert, inputClass } from "@/components/form";
import { StatusPill } from "@/components/tasks/status-pill";
import { postJson } from "@/lib/api-client";

type Row = { id: string; task_id: string; template_name: string; template_version: number; status: string; created_at: string; updated_at: string };
type List = { tasks: Row[]; total: number; page: number; pageSize: number; limits: { dailyLimit: number; usedToday: number } };
type Template = { id: number; name: string; version: number };

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** FR-80: "+ New task" and the expert's own task history, newest first, searchable by Task ID. */
export function TasksDashboard({ firstName }: { firstName: string }) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<List | null>(null);
  const [error, setError] = useState<string>();
  const [dialog, setDialog] = useState(false);

  const load = useCallback(async (query: string, p: number) => {
    const res = await fetch(`/api/tasks?q=${encodeURIComponent(query)}&page=${p}`, { headers: { accept: "application/json" } });
    if (res.status === 401) return window.location.reload();
    if (!res.ok) return setError("Couldn't load your tasks. Refresh to try again.");
    setData(await res.json());
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void load(q, page), q ? 250 : 0);
    return () => clearTimeout(t);
  }, [q, page, load]);

  // Keep statuses fresh while anything is running.
  useEffect(() => {
    if (!data?.tasks.some((t) => ["QUEUED", "GENERATING", "REVIEWING"].includes(t.status))) return;
    const t = setInterval(() => void load(q, page), 4000);
    return () => clearInterval(t);
  }, [data, q, page, load]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-gold">Task workspace</p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight">Hi {firstName}, what are we working on?</h1>
          {data && (
            <p className="mt-2 text-sm text-muted">
              {data.limits.usedToday} of {data.limits.dailyLimit} tasks used today
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => setDialog(true)}
          className="rounded-2xl border-2 border-foreground bg-gold-bright px-5 py-3 font-semibold text-[#17150f] shadow-[4px_4px_0_var(--foreground)] transition-all hover:translate-x-[2px] hover:translate-y-[2px] hover:shadow-[2px_2px_0_var(--foreground)]"
        >
          + New task
        </button>
      </div>

      <div className="mt-8">
        <label htmlFor="task-search" className="sr-only">
          Search by Task ID
        </label>
        <input
          id="task-search"
          type="search"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          placeholder="Search by Task ID"
          className={inputClass}
        />
      </div>

      <FormAlert message={error} />

      <div className="mt-5 overflow-hidden rounded-2xl border border-border bg-card">
        {!data ? (
          <p className="p-6 text-muted">Loading…</p>
        ) : data.tasks.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-4xl" aria-hidden="true">
              🗂️
            </p>
            <p className="mt-3 font-semibold">{q ? "No tasks match that Task ID." : "No tasks yet."}</p>
            {!q && <p className="mt-1 text-sm text-muted">Click “+ New task” and enter a Task ID to get an AI draft.</p>}
          </div>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="bg-subtle text-xs text-muted uppercase">
              <tr>
                <th className="px-4 py-2.5 font-semibold">Task ID</th>
                <th className="hidden px-4 py-2.5 font-semibold sm:table-cell">Template</th>
                <th className="px-4 py-2.5 font-semibold">Status</th>
                <th className="hidden px-4 py-2.5 font-semibold md:table-cell">Updated</th>
              </tr>
            </thead>
            <tbody data-testid="task-history">
              {data.tasks.map((t) => (
                <tr key={t.id} className="border-t border-border hover:bg-subtle/60">
                  <td className="px-4 py-3">
                    <Link href={`/tasks/${t.id}`} className="font-mono font-semibold underline-offset-2 hover:underline">
                      {t.task_id}
                    </Link>
                  </td>
                  <td className="hidden px-4 py-3 text-muted sm:table-cell">
                    {t.template_name} <span className="text-xs">· v{t.template_version}</span>
                  </td>
                  <td className="px-4 py-3">
                    <StatusPill status={t.status} />
                  </td>
                  <td className="hidden px-4 py-3 text-muted md:table-cell">{when(t.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {pages > 1 && (
        <div className="mt-4 flex items-center justify-center gap-3 text-sm">
          <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)} className="rounded-lg border border-border px-3 py-1.5 disabled:opacity-40">
            ← Newer
          </button>
          <span className="text-muted">
            Page {page} of {pages}
          </span>
          <button type="button" disabled={page >= pages} onClick={() => setPage(page + 1)} className="rounded-lg border border-border px-3 py-1.5 disabled:opacity-40">
            Older →
          </button>
        </div>
      )}

      {dialog && <NewTaskDialog onClose={() => setDialog(false)} />}
    </>
  );
}

/** FR-81: Task ID + template + brief; an existing Task ID opens the existing record (FR-87). */
function NewTaskDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const ref = useRef<HTMLDialogElement>(null);
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [fields, setFields] = useState<Record<string, string | string[] | undefined>>({});

  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    void fetch("/api/task-templates", { headers: { accept: "application/json" } })
      .then((r) => r.json())
      .then((d) => setTemplates(d.templates ?? []));
    // A modal <dialog> makes the rest of the document inert. Next keeps the previous page alive
    // (hidden) after navigating, so close it whenever this component is hidden or unmounted.
    return () => dialog?.close();
  }, []);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const taskId = String(f.get("taskId") ?? "").trim();
    if (!/^[A-Za-z0-9_-]{3,64}$/.test(taskId)) {
      return setFields({ taskId: "Task ID: 3–64 characters, letters, digits, - and _ only." });
    }
    setPending(true);
    setError(undefined);
    setFields({});
    const r = await postJson<{ id: string; existing: boolean }>("/api/tasks", {
      taskId,
      templateId: Number(f.get("templateId")),
      brief: String(f.get("brief") ?? ""),
    });
    if (r.ok) {
      ref.current?.close();
      return router.push(`/tasks/${r.id}${r.existing ? "?existing=1" : ""}`);
    }
    setPending(false);
    setError(r.error);
    setFields(r.fields ?? {});
  }

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      className="m-auto w-[min(92vw,36rem)] rounded-2xl border-2 border-foreground bg-card p-0 text-foreground shadow-[6px_6px_0_var(--foreground)] backdrop:bg-black/40"
    >
      <form onSubmit={onSubmit} className="space-y-5 p-6" noValidate>
        <div className="flex items-start justify-between">
          <h2 className="text-xl font-bold">New task</h2>
          <button type="button" onClick={() => ref.current?.close()} aria-label="Close" className="rounded-lg px-2 text-xl text-muted hover:bg-subtle">
            ×
          </button>
        </div>
        <FormAlert message={error} />
        <div className="space-y-1.5">
          <label htmlFor="taskId" className="block text-sm font-medium">
            Task ID
          </label>
          <input
            id="taskId"
            name="taskId"
            autoFocus
            required
            maxLength={64}
            autoComplete="off"
            placeholder="e.g. TSK-12345"
            aria-invalid={!!fields.taskId || undefined}
            className={`${inputClass} font-mono`}
          />
          <p className={`text-[13px] ${fields.taskId ? "text-danger" : "text-muted"}`}>
            {fields.taskId ? String(fields.taskId) : "3–64 characters: letters, digits, - and _. An existing Task ID opens its history."}
          </p>
        </div>
        <div className="space-y-1.5">
          <label htmlFor="templateId" className="block text-sm font-medium">
            Template
          </label>
          <select id="templateId" name="templateId" required className={inputClass} disabled={!templates}>
            {(templates ?? []).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          {templates?.length === 0 && <p className="text-[13px] text-danger">No active templates. Ask an admin to add one.</p>}
          {fields.templateId && <p className="text-[13px] text-danger">{String(fields.templateId)}</p>}
        </div>
        <Field id="brief" label="Task brief" error={fields.brief} hint="Paste the problem statement and any constraints. Without it Claude only sees the Task ID.">
          <textarea
            id="brief"
            name="brief"
            rows={6}
            maxLength={50_000}
            placeholder="Paste the task here…"
            aria-invalid={!!fields.brief || undefined}
            className={`${inputClass} resize-y`}
          />
        </Field>
        <button
          type="submit"
          disabled={pending || !templates?.length}
          className="w-full rounded-xl bg-foreground px-4 py-3 font-medium text-background hover:opacity-85 disabled:opacity-50"
        >
          {pending ? "Starting…" : "Start task"}
        </button>
      </form>
    </dialog>
  );
}
