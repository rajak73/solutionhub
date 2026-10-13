"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Field, FormAlert, SubmitButton, inputClass } from "@/components/form";
import { postJson } from "@/lib/api-client";

export function ForgotPasswordForm() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    setError(undefined);
    const r = await postJson<{ message: string }>("/api/auth/forgot-password", {
      email: new FormData(e.currentTarget).get("email"),
    });
    setPending(false);
    if (r.ok) return setMessage(r.message);
    if (r.code === "IP_BLOCKED") return router.push("/blocked");
    setError(r.error);
  }

  if (message) {
    return (
      <div role="status" className="space-y-3 text-center">
        <span aria-hidden="true" className="text-5xl">
          📧
        </span>
        <p className="text-muted">{message} The link works once and expires in an hour.</p>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5" noValidate>
      <FormAlert message={error} />
      <Field id="email" label="Account email">
        <input id="email" name="email" type="email" autoComplete="email" required placeholder="you@example.com" className={inputClass} />
      </Field>
      <SubmitButton pending={pending}>{pending ? "Sending…" : "Email me a reset link"}</SubmitButton>
      <p className="text-center text-xs text-muted">A reset never unlocks a locked account and never changes your registered device.</p>
    </form>
  );
}
