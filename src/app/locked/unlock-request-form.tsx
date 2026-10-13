"use client";

import { useState, type FormEvent } from "react";
import { Field, FormAlert, SubmitButton, inputClass } from "@/components/form";
import { postJson } from "@/lib/api-client";

/** FR-34: "Request unlock" on the locked page; creates a ticket in the admin queue. */
export function UnlockRequestForm() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [fields, setFields] = useState<Record<string, string | string[] | undefined>>({});
  const [done, setDone] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setPending(true);
    setError(undefined);
    const r = await postJson("/api/auth/unlock-request", { email: f.get("email"), message: f.get("message") });
    setPending(false);
    if (r.ok) return setDone(true);
    setError(r.error);
    setFields(r.fields ?? {});
  }

  if (done) {
    return (
      <p role="status" className="mt-4 rounded-xl bg-mint-soft p-4 text-sm">
        ✅ Thanks. If this account is locked, your request is now with our admins. We&apos;ll email you once it&apos;s
        reviewed.
      </p>
    );
  }

  return (
    <form onSubmit={onSubmit} className="mt-5 space-y-4" noValidate>
      <FormAlert message={error} />
      <Field id="unlock-email" label="Account email" error={fields.email}>
        <input id="unlock-email" name="email" type="email" autoComplete="email" placeholder="you@example.com" required className={inputClass} />
      </Field>
      <Field id="unlock-message" label="What happened?" error={fields.message}>
        <textarea
          id="unlock-message"
          name="message"
          rows={4}
          maxLength={1000}
          required
          placeholder="e.g. I bought a new laptop and logged in from it."
          className={`${inputClass} resize-y`}
        />
      </Field>
      <SubmitButton pending={pending}>{pending ? "Sending…" : "Send unlock request"}</SubmitButton>
    </form>
  );
}
