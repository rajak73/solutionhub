"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useActionState } from "react";
import { signup, type SignupState } from "@/app/actions/auth";
import { DeviceWarning } from "@/components/device-warning";
import { Field, FormAlert, PasswordInput, PhoneInput, SubmitButton, inputClass } from "@/components/form";
import { storeDeviceToken, withDeviceSignals } from "@/lib/device-client";

export function SignupForm() {
  const router = useRouter();
  const [state, action, pending] = useActionState(async (prev: SignupState, formData: FormData) => {
    const result = await signup(prev, await withDeviceSignals(formData));
    if (result?.ok) {
      await storeDeviceToken(result.deviceToken);
      router.push("/");
    } else if (result && "locked" in result) {
      router.push("/locked");
    }
    return result;
  }, undefined);
  const errors = state && "errors" in state ? state.errors : undefined;
  const values = state && "values" in state ? state.values : undefined;
  const leaving = !!state && (state.ok || "locked" in state);

  return (
    <form action={action} className="space-y-5" noValidate>
      <FormAlert message={errors?.form} />

      <Field id="name" label="Full name" error={errors?.name}>
        <input
          id="name"
          name="name"
          autoComplete="name"
          placeholder="Your full name"
          required
          defaultValue={values?.name}
          aria-invalid={!!errors?.name || undefined}
          aria-describedby={errors?.name ? "name-error" : undefined}
          className={inputClass}
        />
      </Field>

      <Field id="email" label="Email address" error={errors?.email}>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          placeholder="you@example.com"
          required
          defaultValue={values?.email}
          aria-invalid={!!errors?.email || undefined}
          aria-describedby={errors?.email ? "email-error" : undefined}
          className={inputClass}
        />
      </Field>

      <Field id="phone" label="Phone number" error={errors?.phone}>
        <PhoneInput defaultDialCode={values?.dialCode} defaultNumber={values?.phone} invalid={!!errors?.phone} />
      </Field>

      <Field
        id="password"
        label="Password"
        error={errors?.password}
        hint="At least 8 characters, with a letter and a number."
      >
        <PasswordInput
          id="password"
          name="password"
          autoComplete="new-password"
          placeholder="Create a password"
          invalid={!!errors?.password}
        />
      </Field>

      <Field id="confirmPassword" label="Confirm password" error={errors?.confirmPassword}>
        <PasswordInput
          id="confirmPassword"
          name="confirmPassword"
          autoComplete="new-password"
          placeholder="Repeat your password"
          invalid={!!errors?.confirmPassword}
        />
      </Field>

      <DeviceWarning signup />

      <SubmitButton pending={pending || leaving}>
        {pending || leaving ? "Creating account…" : "Create account"}
      </SubmitButton>

      <p className="text-center text-xs leading-relaxed text-muted">
        Both email and phone number are required. You can log in with either one. By signing up you agree to
        device checks and network checks as described in our{" "}
        <Link href="/privacy" className="underline underline-offset-2">
          privacy notice
        </Link>
        .
      </p>
    </form>
  );
}
