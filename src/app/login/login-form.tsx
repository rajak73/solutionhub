"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Captcha, type CaptchaConfig } from "@/components/captcha";
import { DeviceWarning } from "@/components/device-warning";
import { Field, FormAlert, PasswordInput, SubmitButton, inputClass } from "@/components/form";
import { postJson, rememberLock } from "@/lib/api-client";
import { deviceSignals, storeDeviceToken } from "@/lib/device-client";

/** FR-60: email/username + password only. No signup link, no social login. */
export function LoginForm({ captcha }: { captcha: CaptchaConfig }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [needCaptcha, setNeedCaptcha] = useState(false);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaKey, setCaptchaKey] = useState(0);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setPending(true);
    setError(undefined);
    const result = await postJson<{ deviceToken: string }>("/api/auth/login", {
      email: form.get("email"),
      password: form.get("password"),
      captchaToken,
      ...(await deviceSignals()),
    });

    if (result.ok) {
      await storeDeviceToken(result.deviceToken); // FR-11 mirror
      router.push("/tasks");
      router.refresh();
      return; // keep the button busy while navigating
    }
    if (result.code === "ACCOUNT_LOCKED") {
      rememberLock(result.lock);
      return router.push("/locked");
    }
    if (result.code === "IP_BLOCKED") return router.push("/blocked");

    setPending(false);
    setError(result.error);
    if (result.captcha) {
      setNeedCaptcha(true);
      setCaptchaToken("");
      setCaptchaKey((k) => k + 1); // a used token can't be reused
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5" noValidate>
      <FormAlert message={error} />

      <Field id="email" label="Email or username">
        <input
          id="email"
          name="email"
          type="text"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="you@example.com"
          required
          className={inputClass}
        />
      </Field>

      <Field
        id="password"
        label="Password"
        hint={
          <Link href="/forgot-password" className="font-medium text-foreground underline-offset-2 hover:underline">
            Forgot password?
          </Link>
        }
      >
        <PasswordInput id="password" name="password" autoComplete="current-password" placeholder="Your password" />
      </Field>

      {needCaptcha && <Captcha key={captchaKey} config={captcha} onToken={setCaptchaToken} />}

      <DeviceWarning />

      <SubmitButton pending={pending}>{pending ? "Logging in…" : "Log in"}</SubmitButton>
    </form>
  );
}
