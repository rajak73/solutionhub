"use client";

import { useActionState } from "react";
import { requestUnlock } from "@/app/actions/auth";
import { Field, FormAlert, SubmitButton, inputClass } from "@/components/form";

export function UnlockRequestForm() {
  const [state, action, pending] = useActionState(requestUnlock, undefined);

  if (state?.done) {
    return (
      <p role="status" className="mt-4 rounded-xl bg-mint-soft p-4 text-sm">
        ✅ Thanks. If this account is locked, your request is now with our admins. We&apos;ll email you once it&apos;s
        reviewed.
      </p>
    );
  }

  return (
    <form action={action} className="mt-5 space-y-4" noValidate>
      <FormAlert message={state && !state.done ? state.error : undefined} />
      <Field id="unlock-email" label="Account email">
        <input
          id="unlock-email"
          name="email"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          required
          className={inputClass}
        />
      </Field>
      <Field id="unlock-message" label="What happened?">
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
