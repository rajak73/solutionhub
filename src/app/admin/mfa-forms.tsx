"use client";

import { useActionState } from "react";
import { enableAdminTotp, verifyAdminTotp } from "@/app/actions/admin";
import { FormAlert, SubmitButton, inputClass } from "@/components/form";

export function TotpCodeForm({ mode }: { mode: "setup" | "verify" }) {
  const [state, action, pending] = useActionState(mode === "setup" ? enableAdminTotp : verifyAdminTotp, undefined);
  return (
    <form action={action} className="space-y-4">
      <FormAlert message={state && !state.ok ? state.error : undefined} />
      <label htmlFor="code" className="block text-sm font-medium">
        6-digit code from your authenticator app
      </label>
      <input
        id="code"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        maxLength={6}
        required
        placeholder="123456"
        className={`${inputClass} text-center font-mono text-2xl tracking-[0.4em]`}
      />
      <SubmitButton pending={pending}>{mode === "setup" ? "Turn on 2FA" : "Verify"}</SubmitButton>
    </form>
  );
}
