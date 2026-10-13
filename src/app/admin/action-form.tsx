"use client";

import { useActionState, type ReactNode } from "react";
import type { AdminActionState } from "@/app/actions/admin";

type Action = (prev: AdminActionState, formData: FormData) => Promise<AdminActionState>;

/** Admin form with a required reason note (FR-32) and an inline result message. */
export function ActionForm({
  action,
  children,
  submitLabel,
  tone = "dark",
  notePlaceholder = "Reason (required)",
  withNote = true,
  className = "",
}: {
  action: Action;
  children?: ReactNode;
  submitLabel: string;
  tone?: "dark" | "danger" | "mint";
  notePlaceholder?: string;
  withNote?: boolean;
  className?: string;
}) {
  const [state, formAction, pending] = useActionState(action, undefined);
  const btn = {
    dark: "bg-foreground text-background",
    danger: "bg-danger text-white",
    mint: "bg-mint text-white",
  }[tone];

  return (
    <form action={formAction} className={`space-y-2 ${className}`}>
      {children}
      <div className="flex flex-col gap-2 sm:flex-row">
        {withNote && (
          <input
            name="note"
            required
            minLength={3}
            maxLength={500}
            placeholder={notePlaceholder}
            aria-label="Reason note"
            className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-gold"
          />
        )}
        <button
          type="submit"
          disabled={pending}
          className={`shrink-0 rounded-lg px-3.5 py-2 text-sm font-semibold transition-opacity hover:opacity-85 disabled:opacity-50 ${btn}`}
        >
          {pending ? "Working…" : submitLabel}
        </button>
      </div>
      {state && (
        <p role="status" className={`text-sm ${state.ok ? "text-mint" : "text-danger"}`}>
          {state.ok ? `✓ ${state.message}` : state.error}
        </p>
      )}
    </form>
  );
}
