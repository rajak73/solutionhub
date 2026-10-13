"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";
import { login, type LoginMethod, type LoginState } from "@/app/actions/auth";
import { DeviceWarning } from "@/components/device-warning";
import { Field, FormAlert, PasswordInput, PhoneInput, SubmitButton, inputClass } from "@/components/form";
import { storeDeviceToken, withDeviceSignals } from "@/lib/device-client";

const METHODS: { value: LoginMethod; label: string }[] = [
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone number" },
];

export function LoginForm() {
  const router = useRouter();
  const [state, action, pending] = useActionState(async (prev: LoginState, formData: FormData) => {
    const result = await login(prev, await withDeviceSignals(formData));
    if (result?.ok) {
      await storeDeviceToken(result.deviceToken);
      router.push("/");
    } else if (result && "locked" in result) {
      router.push("/locked");
    }
    return result;
  }, undefined);
  const [method, setMethod] = useState<LoginMethod>("email");
  const values = state && "values" in state ? state.values : undefined;
  const error = state && "error" in state ? state.error : undefined;
  const leaving = !!state && (state.ok || "locked" in state);

  return (
    <form action={action} className="space-y-5" noValidate>
      <input type="hidden" name="method" value={method} />

      <div role="radiogroup" aria-label="Log in with" className="grid grid-cols-2 gap-1 rounded-xl bg-subtle p-1">
        {METHODS.map((m) => (
          <button
            key={m.value}
            type="button"
            role="radio"
            aria-checked={method === m.value}
            onClick={() => setMethod(m.value)}
            className={`rounded-lg py-2 text-sm font-medium transition-colors ${
              method === m.value
                ? "bg-card text-foreground shadow-sm ring-1 ring-border"
                : "text-muted hover:text-foreground"
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      <FormAlert message={error} />

      {method === "email" ? (
        <Field id="email" label="Email address">
          <input
            key="email"
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            required
            defaultValue={values?.email}
            className={inputClass}
          />
        </Field>
      ) : (
        <Field id="phone" label="Phone number">
          <PhoneInput defaultDialCode={values?.dialCode} defaultNumber={values?.phone} />
        </Field>
      )}

      <Field id="password" label="Password">
        <PasswordInput id="password" name="password" autoComplete="current-password" placeholder="Your password" />
      </Field>

      <DeviceWarning />

      <SubmitButton pending={pending || leaving}>{pending || leaving ? "Logging in…" : "Log in"}</SubmitButton>
    </form>
  );
}
