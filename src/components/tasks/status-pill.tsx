const STYLES: Record<string, { label: string; cls: string }> = {
  QUEUED: { label: "Queued", cls: "bg-subtle text-muted" },
  GENERATING: { label: "Generating", cls: "bg-sky-soft text-sky" },
  AWAITING_RESPONSE: { label: "Your turn", cls: "bg-gold-soft text-gold" },
  REVIEWING: { label: "Reviewing", cls: "bg-violet-soft text-violet" },
  READY: { label: "Ready", cls: "bg-mint-soft text-mint" },
  FAILED: { label: "Failed", cls: "bg-danger-soft text-danger" },
  CANCELLED: { label: "Cancelled", cls: "bg-subtle text-muted" },
};

export function StatusPill({ status }: { status: string }) {
  const s = STYLES[status] ?? { label: status, cls: "bg-subtle text-muted" };
  const live = status === "GENERATING" || status === "REVIEWING" || status === "QUEUED";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${s.cls}`} data-status={status}>
      {live && <span className="size-1.5 animate-pulse rounded-full bg-current" aria-hidden="true" />}
      {s.label}
    </span>
  );
}
