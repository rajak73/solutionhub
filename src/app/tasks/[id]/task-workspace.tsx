"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { FormAlert } from "@/components/form";
import { Markdown } from "@/components/markdown";
import { StatusPill } from "@/components/tasks/status-pill";
import { postJson } from "@/lib/api-client";

type Generation = { version: number; status: string; output: string | null; truncated: boolean; model: string; effort: string; error: string | null; createdAt: string };
type Resp = { id: number; generationVersion: number; text: string; review: string | null; reviewModel: string; status: string; error: string | null; createdAt: string };
type Detail = {
  id: string;
  taskId: string;
  status: string;
  errorMessage: string | null;
  template: { name: string; version: number };
  brief: string;
  generatedOutput: string | null;
  currentGeneration: number;
  generations: Generation[];
  responses: Resp[];
  notes: string;
  actions: { respond: boolean; regenerate: boolean; cancel: boolean; retry: boolean };
};
type Live = { kind: "generation" | "review"; itemId: number; text: string };

const MAX = 100_000;

export function TaskWorkspace({ id }: { id: string }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [status, setStatus] = useState<string>("");
  const [live, setLive] = useState<Live | null>(null);
  const [note, setNote] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [shownVersion, setShownVersion] = useState<number | null>(null);
  const reopened = useSearchParams().get("existing") === "1"; // FR-87: set by the New task dialog

  const refresh = useCallback(async () => {
    const res = await fetch(`/api/tasks/${id}`, { headers: { accept: "application/json" } });
    if (res.status === 401) return window.location.reload();
    if (!res.ok) return;
    const d: Detail = await res.json();
    setDetail(d);
    setStatus(d.status);
  }, [id]);

  // FR-83 / AC-25: live stream. EventSource reconnects by itself after a drop or a reload;
  // each (re)connect starts with a snapshot of the text streamed so far.
  // The first `snapshot` event also loads the task details.
  useEffect(() => {
    const es = new EventSource(`/api/tasks/${id}/events`);
    es.addEventListener("snapshot", (e) => {
      const d = JSON.parse((e as MessageEvent).data);
      setStatus(d.status);
      setLive(d.live);
      void refresh();
    });
    es.addEventListener("reset", (e) => {
      const d = JSON.parse((e as MessageEvent).data);
      setLive({ kind: d.kind, itemId: d.itemId, text: "" });
    });
    es.addEventListener("delta", (e) => {
      const d = JSON.parse((e as MessageEvent).data);
      setLive((cur) => {
        const base = cur && cur.itemId === d.itemId && cur.kind === d.kind ? cur.text : "";
        if (d.o === base.length) return { kind: d.kind, itemId: d.itemId, text: base + d.t };
        if (d.o < base.length && d.o + d.t.length > base.length) return { kind: d.kind, itemId: d.itemId, text: base + d.t.slice(base.length - d.o) };
        return cur ?? { kind: d.kind, itemId: d.itemId, text: base };
      });
    });
    es.addEventListener("status", (e) => {
      const d = JSON.parse((e as MessageEvent).data);
      setStatus(d.status);
      setNote(d.message);
      if (!["GENERATING", "REVIEWING"].includes(d.status)) setLive(null);
      void refresh();
    });
    // FR-91: a lock or force logout closes this page too (the job keeps running on the server).
    es.addEventListener("force_logout", (e) => {
      es.close();
      const reason = JSON.parse((e as MessageEvent).data).reason;
      if (reason === "LOCKED" || reason === "BANNED") window.location.replace(new URL("/locked", window.location.origin));
      else window.location.reload();
    });
    return () => es.close();
  }, [id, refresh]);

  async function act(path: string, body?: unknown) {
    setBusy(true);
    setError(undefined);
    const r = await postJson(`/api/tasks/${id}/${path}`, body ?? {});
    setBusy(false);
    if (!r.ok) setError(r.error);
    await refresh();
    return r.ok;
  }

  if (!detail) return <p className="text-muted">Loading task…</p>;

  const running = ["QUEUED", "GENERATING", "REVIEWING"].includes(status);
  const generating = status === "QUEUED" || status === "GENERATING";
  const viewing = detail.generations.find((g) => g.version === (shownVersion ?? detail.currentGeneration)) ?? detail.generations[0];
  const streaming = generating && viewing?.version === detail.currentGeneration;
  const draftText = streaming ? (live?.kind === "generation" ? live.text : "") : (viewing?.output ?? "");

  return (
    <>
      <Link href="/tasks" className="text-sm font-medium text-muted hover:text-foreground">
        ← My tasks
      </Link>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-mono text-3xl font-bold tracking-tight">{detail.taskId}</h1>
          <p className="mt-1 text-sm text-muted">
            {detail.template.name} · template v{detail.template.version}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2" data-testid="task-status">
          <StatusPill status={status} />
          {detail.actions.cancel && running && (
            <button type="button" disabled={busy} onClick={() => act("cancel")} className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-subtle">
              Cancel
            </button>
          )}
          {status === "FAILED" && (
            <button type="button" disabled={busy} onClick={() => act("retry")} className="rounded-lg bg-foreground px-3 py-1.5 text-sm font-semibold text-background">
              Retry
            </button>
          )}
          {!running && (
            <button type="button" disabled={busy} onClick={() => act("regenerate")} className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-subtle">
              Regenerate
            </button>
          )}
        </div>
      </div>

      {reopened && (
        <p className="mt-4 rounded-xl bg-subtle p-3.5 text-sm">You already had a task with this Task ID, so it opened as it was. Nothing in it was changed.</p>
      )}
      {detail.brief && (
        <details className="mt-4 rounded-xl border border-border bg-card px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold">Task brief</summary>
          <p className="mt-2 max-h-60 overflow-y-auto text-sm whitespace-pre-wrap">{detail.brief}</p>
        </details>
      )}
      {note && running && <p className="mt-3 text-sm text-muted">{note}</p>}
      {status === "FAILED" && detail.errorMessage && (
        <p role="alert" data-testid="task-error" className="mt-4 rounded-xl border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger">
          {detail.errorMessage} Use <strong>Retry</strong> to try again.
        </p>
      )}
      {status === "CANCELLED" && <p className="mt-4 rounded-xl bg-subtle p-3.5 text-sm">This run was cancelled.</p>}
      <FormAlert message={error} />

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <section className="rounded-2xl border-2 border-foreground bg-card p-5" aria-labelledby="draft-h">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="draft-h" className="font-semibold">
              AI draft
            </h2>
            <div className="flex items-center gap-2">
              {detail.generations.length > 1 &&
                detail.generations.map((g) => (
                  <button
                    key={g.version}
                    type="button"
                    onClick={() => setShownVersion(g.version)}
                    aria-pressed={viewing?.version === g.version}
                    className={`rounded-md px-2 py-0.5 text-xs font-semibold ${viewing?.version === g.version ? "bg-foreground text-background" : "bg-subtle text-muted"}`}
                  >
                    v{g.version}
                  </button>
                ))}
              <CopyButton text={draftText} />
            </div>
          </div>
          {viewing && <p className="mt-1 text-xs text-muted">{viewing.model} · effort {viewing.effort}</p>}
          <div className={`mt-4 max-h-[60vh] min-h-40 overflow-y-auto rounded-xl bg-subtle p-4 text-[15px] leading-relaxed ${streaming ? "whitespace-pre-wrap" : ""}`} data-testid="draft">
            {!draftText ? (
              <span className="text-muted">{generating ? "Claude is thinking…" : "No output."}</span>
            ) : streaming ? (
              <>
                {draftText}
                <span className="ml-0.5 inline-block h-4 w-2 animate-pulse bg-foreground/60 align-middle" aria-hidden="true" />
              </>
            ) : (
              <Markdown text={draftText} />
            )}
          </div>
          {viewing?.truncated && <p className="mt-2 text-xs text-gold">This draft hit the maximum length and may be cut off.</p>}
          {viewing?.status === "FAILED" && viewing.error && <p className="mt-2 text-xs text-danger">{viewing.error}</p>}
        </section>

        <ResponseBox detail={detail} disabled={busy || !detail.actions.respond || running} onSubmit={(text) => act("responses", { pastedText: text })} />
      </div>

      {(detail.responses.length > 0 || (status === "REVIEWING" && live?.kind === "review")) && (
        <section className="mt-8" aria-labelledby="reviews-h">
          <h2 id="reviews-h" className="text-xl font-bold">
            Responses &amp; reviews
          </h2>
          <div className="mt-4 space-y-5" data-testid="reviews">
            {detail.responses.map((r) => (
              <article key={r.id} className="grid gap-4 rounded-2xl border border-border bg-card p-5 lg:grid-cols-2">
                <div>
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold">Your response · draft v{r.generationVersion}</h3>
                    <CopyButton text={r.text} />
                  </div>
                  <p className="mt-2 max-h-80 overflow-y-auto rounded-xl bg-subtle p-3 text-sm whitespace-pre-wrap">{r.text}</p>
                </div>
                <div>
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold">Review · {r.reviewModel}</h3>
                    {r.review && <CopyButton text={r.review} />}
                  </div>
                  <div className={`mt-2 max-h-80 overflow-y-auto rounded-xl bg-violet-soft p-3 text-sm ${r.review ? "" : "whitespace-pre-wrap"}`} data-testid="review">
                    {r.review ? (
                      <Markdown text={r.review} />
                    ) : r.status === "RUNNING" || r.status === "QUEUED" ? (
                      (live?.kind === "review" && live.itemId === r.id && live.text) || "Reviewing…"
                    ) : r.status === "FAILED" ? (
                      <span className="text-danger">{r.error}</span>
                    ) : (
                      "Cancelled."
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      <Notes id={id} initial={detail.notes} />
    </>
  );
}

function ResponseBox({ detail, disabled, onSubmit }: { detail: Detail; disabled: boolean; onSubmit: (t: string) => Promise<boolean> }) {
  const [text, setText] = useState("");
  const waitingForDraft = !detail.generatedOutput;
  return (
    <section className="rounded-2xl border-2 border-foreground bg-card p-5" aria-labelledby="resp-h">
      <h2 id="resp-h" className="font-semibold">
        Your response
      </h2>
      <p className="mt-1 text-sm text-muted">
        {waitingForDraft ? "You can respond once the AI draft is ready." : "Paste or write your response. A second model will review it."}
      </p>
      <label htmlFor="response" className="sr-only">
        Your response
      </label>
      <textarea
        id="response"
        value={text}
        maxLength={MAX}
        onChange={(e) => setText(e.target.value)}
        disabled={waitingForDraft}
        rows={12}
        placeholder="Paste or write your response here…"
        className="mt-4 w-full resize-y rounded-xl border border-border bg-background p-3.5 text-[15px] outline-none focus:border-gold focus:ring-4 focus:ring-gold/15 disabled:opacity-50"
      />
      <div className="mt-2 flex items-center justify-between gap-3">
        <span className="text-xs text-muted">
          {text.length.toLocaleString()} / {MAX.toLocaleString()}
        </span>
        <button
          type="button"
          disabled={disabled || !text.trim()}
          onClick={async () => {
            if (await onSubmit(text)) setText("");
          }}
          className="rounded-xl bg-foreground px-4 py-2.5 text-sm font-semibold text-background hover:opacity-85 disabled:opacity-40"
        >
          {detail.responses.length ? "Submit revised response" : "Submit for review"}
        </button>
      </div>
    </section>
  );
}

function Notes({ id, initial }: { id: string; initial: string }) {
  const [value, setValue] = useState(initial);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const unsaved = useRef<string | null>(null); // the latest edit not yet sent
  const queue = useRef(Promise.resolve()); // one PATCH at a time, so an older save never lands last
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const notes = unsaved.current;
    if (notes === null) return;
    unsaved.current = null;
    queue.current = queue.current.then(async () => {
      // keepalive lets the last save finish after the page is left.
      const ok = await fetch(`/api/tasks/${id}`, {
        method: "PATCH",
        keepalive: true,
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ notes }),
      }).then((r) => r.ok, () => false);
      if (!ok) unsaved.current ??= notes;
      setState(!ok ? "failed" : unsaved.current === null ? "saved" : "saving");
    });
  }, [id]);

  // "← My tasks" unmounts this and closing the tab fires pagehide: send the last edit either way.
  useEffect(() => {
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  return (
    <section className="mt-8 rounded-2xl border border-border bg-card p-5" aria-labelledby="notes-h">
      <div className="flex items-center justify-between">
        <h2 id="notes-h" className="font-semibold">
          Private notes
        </h2>
        <span className={`text-xs ${state === "failed" ? "text-danger" : "text-muted"}`} aria-live="polite">
          {state === "failed" ? (
            <>
              Not saved.{" "}
              <button type="button" onClick={flush} className="font-semibold underline">
                Retry
              </button>
            </>
          ) : state === "saving" ? (
            "Saving…"
          ) : state === "saved" ? (
            "Saved"
          ) : (
            "Only you can see these"
          )}
        </span>
      </div>
      <label htmlFor="notes" className="sr-only">
        Private notes
      </label>
      <textarea
        id="notes"
        value={value}
        maxLength={20_000}
        onChange={(e) => {
          setValue(e.target.value);
          unsaved.current = e.target.value;
          setState("saving");
          clearTimeout(timer.current);
          timer.current = setTimeout(flush, 600);
        }}
        rows={4}
        className="mt-3 w-full resize-y rounded-xl border border-border bg-background p-3 text-sm outline-none focus:border-gold"
      />
    </section>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      disabled={!text}
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      className="rounded-md border border-border px-2 py-0.5 text-xs font-medium hover:bg-subtle disabled:opacity-40"
    >
      {done ? "Copied ✓" : "Copy"}
    </button>
  );
}
