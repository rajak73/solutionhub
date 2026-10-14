"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { DeviceWarning } from "@/components/device-warning";
import { Field, FormAlert, PasswordInput, SubmitButton } from "@/components/form";
import { postJson, rememberLock } from "@/lib/api-client";
import { deviceSignals, storeDeviceToken } from "@/lib/device-client";

/** FR-68 set-password (binds this browser and logs in) and FR-69 reset-password. */
export function SetPasswordForm({
  token,
  email,
  purpose,
  minLength,
}: {
  token: string;
  email: string;
  purpose: "SET" | "RESET";
  minLength: number;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<{ password?: string | string[]; confirm?: string }>({});
  const [done, setDone] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const password = String(f.get("password") ?? "");
    if (password.length < minLength) return setFieldErrors({ password: `Use at least ${minLength} characters.` });
    if (password !== f.get("confirm")) return setFieldErrors({ confirm: "Passwords don't match." });
    setFieldErrors({});
    setError(undefined);
    setPending(true);

    if (purpose === "SET") {
      const r = await postJson<{ deviceToken: string }>("/api/auth/set-password", { token, password, ...(await deviceSignals()) });
      if (r.ok) {
        await storeDeviceToken(r.deviceToken);
        router.push("/tasks");
        router.refresh();
        return;
      }
      if (r.code === "ACCOUNT_LOCKED") {
        rememberLock(r.lock);
        return router.push("/locked");
      }
      if (r.code === "IP_BLOCKED") return router.push("/blocked");
      setPending(false);
      setError(r.error);
      setFieldErrors({ password: r.fields?.password });
      return;
    }

    const r = await postJson("/api/auth/reset-password", { token, password });
    setPending(false);
    if (r.ok) return setDone(true);
    if (r.code === "IP_BLOCKED") return router.push("/blocked");
    setError(r.error);
    setFieldErrors({ password: r.fields?.password });
  }

  if (done) {
    return (
      <div role="status" className="space-y-4 text-center">
        <span aria-hidden="true" className="text-5xl">
          ✅
        </span>
        <p className="font-semibold">Password changed</p>
        <p className="text-muted">Log in from your registered browser. Logging in anywhere else will lock your account.</p>
        <button type="button" onClick={() => router.push("/login")} className="font-medium underline underline-offset-2">
          Go to log in
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5" noValidate>
      <p className="rounded-xl bg-subtle p-3 text-sm">
        Account: <strong>{email}</strong>
      </p>
      <FormAlert message={error} />
      <Field id="password" label="New password" error={fieldErrors.password} hint={`At least ${minLength} characters. Avoid common passwords.`}>
        <PasswordInput id="password" name="password" autoComplete="new-password" placeholder="Create a password" invalid={!!fieldErrors.password} />
      </Field>
      <Field id="confirm" label="Confirm password" error={fieldErrors.confirm}>
        <PasswordInput id="confirm" name="confirm" autoComplete="new-password" placeholder="Repeat it" invalid={!!fieldErrors.confirm} />
      </Field>
      {purpose === "SET" ? (
        <DeviceWarning setup />
      ) : (
        <p className="rounded-xl border border-gold/40 bg-gold-soft p-3.5 text-[13px]">
          🔐 Resetting your password doesn&apos;t change your registered device.
        </p>
      )}
      <SubmitButton pending={pending}>
        {pending ? "Saving…" : purpose === "SET" ? "Set password and log in" : "Change password"}
      </SubmitButton>
    </form>
  );
}
