"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Captcha, type CaptchaConfig } from "@/components/captcha";
import { Field, FormAlert, PhoneInput, SubmitButton, inputClass } from "@/components/form";
import { postJson } from "@/lib/api-client";

type Details = { fullName: string; email: string; dialCode: string; phone: string; organisation: string; reason: string };
type Errors = Record<string, string | string[] | undefined>;

/** FR-61/62: details → email OTP → CAPTCHA → PENDING request. */
export function RequestAccessForm({ captcha, mobileOtp }: { captcha: CaptchaConfig; mobileOtp: boolean }) {
  const router = useRouter();
  const [step, setStep] = useState<"details" | "verify" | "done">("details");
  const [details, setDetails] = useState<Details | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [fields, setFields] = useState<Errors>({});
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaKey, setCaptchaKey] = useState(0);
  const [doneMessage, setDoneMessage] = useState("");

  function handleFailure(r: { code: string; error: string; fields?: Errors }) {
    if (r.code === "IP_BLOCKED") return router.push("/blocked");
    setError(r.error);
    setFields(r.fields ?? {});
  }

  async function sendCode(d: Details) {
    setPending(true);
    setError(undefined);
    setFields({});
    const r = await postJson("/api/access-requests/otp", { email: d.email, dialCode: d.dialCode, phone: d.phone });
    setPending(false);
    if (!r.ok) return handleFailure(r);
    setDetails(d);
    setStep("verify");
  }

  async function onDetails(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const d: Details = {
      fullName: String(f.get("fullName") ?? ""),
      email: String(f.get("email") ?? ""),
      dialCode: String(f.get("dialCode") ?? "+91"),
      phone: String(f.get("phone") ?? ""),
      organisation: String(f.get("organisation") ?? ""),
      reason: String(f.get("reason") ?? ""),
    };
    const errs: Errors = {};
    if (d.fullName.trim().length < 2) errs.fullName = "Enter your full name.";
    if (!d.email.includes("@")) errs.email = "Enter a valid email address.";
    if (!d.phone.trim()) errs.phone = "Mobile number is required.";
    if (Object.keys(errs).length) return setFields(errs);
    await sendCode(d);
  }

  async function onVerify(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!details) return;
    const f = new FormData(e.currentTarget);
    setPending(true);
    setError(undefined);
    setFields({});
    const r = await postJson<{ message: string }>("/api/access-requests", {
      ...details,
      emailOtp: f.get("emailOtp"),
      phoneOtp: f.get("phoneOtp") ?? "",
      captchaToken,
    });
    setPending(false);
    if (r.ok) {
      setDoneMessage(r.message);
      setStep("done");
      return;
    }
    handleFailure(r);
    setCaptchaToken("");
    setCaptchaKey((k) => k + 1);
  }

  if (step === "done") {
    return (
      <div role="status" className="space-y-3 text-center">
        <span aria-hidden="true" className="text-5xl">
          📬
        </span>
        <p className="text-lg font-semibold">Request sent</p>
        <p className="text-muted">{doneMessage}</p>
      </div>
    );
  }

  if (step === "verify" && details) {
    return (
      <form onSubmit={onVerify} className="space-y-5" noValidate>
        <p className="rounded-xl bg-sky-soft p-3.5 text-sm">
          We emailed a 6-digit code to <strong>{details.email}</strong>. It expires in 10 minutes.
        </p>
        <FormAlert message={error} />
        <Field id="emailOtp" label="Email code" error={fields.emailOtp}>
          <input
            id="emailOtp"
            name="emailOtp"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            required
            placeholder="123456"
            className={`${inputClass} text-center font-mono text-xl tracking-[0.4em]`}
          />
        </Field>
        {mobileOtp && (
          <Field id="phoneOtp" label="SMS code" error={fields.phoneOtp}>
            <input
              id="phoneOtp"
              name="phoneOtp"
              inputMode="numeric"
              maxLength={6}
              required
              placeholder="123456"
              className={`${inputClass} text-center font-mono text-xl tracking-[0.4em]`}
            />
          </Field>
        )}
        <Captcha key={captchaKey} config={captcha} onToken={setCaptchaToken} />
        <SubmitButton pending={pending}>{pending ? "Sending request…" : "Verify and send request"}</SubmitButton>
        <div className="flex justify-between text-sm">
          <button type="button" className="font-medium underline-offset-2 hover:underline" onClick={() => setStep("details")}>
            ← Edit details
          </button>
          <button
            type="button"
            className="font-medium underline-offset-2 hover:underline disabled:opacity-50"
            disabled={pending}
            onClick={() => sendCode(details)}
          >
            Send a new code
          </button>
        </div>
      </form>
    );
  }

  const d = details;
  return (
    <form onSubmit={onDetails} className="space-y-5" noValidate>
      <FormAlert message={error} />
      <Field id="fullName" label="Full name" error={fields.fullName}>
        <input id="fullName" name="fullName" autoComplete="name" required defaultValue={d?.fullName} placeholder="Your full name" className={inputClass} />
      </Field>
      <Field id="email" label="Email address" error={fields.email}>
        <input id="email" name="email" type="email" autoComplete="email" required defaultValue={d?.email} placeholder="you@example.com" className={inputClass} />
      </Field>
      <Field id="phone" label="Mobile number" error={fields.phone}>
        <PhoneInput defaultDialCode={d?.dialCode} defaultNumber={d?.phone} invalid={!!fields.phone} />
      </Field>
      <Field id="organisation" label="Organisation (optional)" error={fields.organisation}>
        <input id="organisation" name="organisation" autoComplete="organization" defaultValue={d?.organisation} placeholder="College, company or coaching centre" className={inputClass} />
      </Field>
      <Field id="reason" label="Why do you need access? (optional)" error={fields.reason}>
        <textarea id="reason" name="reason" rows={3} maxLength={1000} defaultValue={d?.reason} placeholder="e.g. Preparing for JEE, need maths and physics practice" className={`${inputClass} resize-y`} />
      </Field>
      <SubmitButton pending={pending}>{pending ? "Sending code…" : "Send verification code"}</SubmitButton>
    </form>
  );
}
