"use client";

import { useState, type ReactNode } from "react";
import { DEFAULT_DIAL_CODE, DIAL_CODES } from "@/lib/countries";

const inputBase =
  "rounded-xl border border-border bg-background px-3.5 py-2.5 text-[15px] outline-none transition-[border-color,box-shadow] placeholder:text-muted/70 focus:border-gold focus:ring-4 focus:ring-gold/15 aria-invalid:border-danger aria-invalid:focus:ring-danger/15";

export const inputClass = `${inputBase} w-full`;

export function Field({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  error?: string | string[];
  hint?: ReactNode;
  children: ReactNode;
}) {
  const errors = Array.isArray(error) ? error : error ? [error] : [];
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {children}
      {errors.length > 0 ? (
        <div id={`${id}-error`} className="space-y-0.5 text-[13px] text-danger" aria-live="polite">
          {errors.map((e) => (
            <p key={e}>{e}</p>
          ))}
        </div>
      ) : (
        hint && <div className="text-[13px] text-muted">{hint}</div>
      )}
    </div>
  );
}

export function PhoneInput({
  defaultDialCode,
  defaultNumber,
  invalid,
}: {
  defaultDialCode?: string;
  defaultNumber?: string;
  invalid?: boolean;
}) {
  return (
    <div className="flex gap-2">
      <select
        name="dialCode"
        aria-label="Country code"
        defaultValue={defaultDialCode || DEFAULT_DIAL_CODE}
        className={`${inputBase} w-[7.5rem] shrink-0 cursor-pointer pr-2`}
      >
        {DIAL_CODES.map((c) => (
          <option key={c.code} value={c.code}>
            {c.code} {c.label}
          </option>
        ))}
      </select>
      <input
        id="phone"
        name="phone"
        type="tel"
        inputMode="numeric"
        autoComplete="tel-national"
        placeholder="98765 43210"
        required
        defaultValue={defaultNumber}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? "phone-error" : undefined}
        className={`${inputBase} min-w-0 flex-1`}
      />
    </div>
  );
}

export function PasswordInput({
  id,
  name,
  autoComplete,
  invalid,
  placeholder,
}: {
  id: string;
  name: string;
  autoComplete: "new-password" | "current-password";
  invalid?: boolean;
  placeholder?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <input
        id={id}
        name={name}
        type={visible ? "text" : "password"}
        autoComplete={autoComplete}
        placeholder={placeholder}
        required
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
        className={`${inputClass} pr-16`}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        className="absolute inset-y-0 right-2 my-auto h-7 rounded-md px-2 text-xs font-medium text-muted hover:bg-subtle hover:text-foreground"
        aria-label={visible ? "Hide password" : "Show password"}
      >
        {visible ? "Hide" : "Show"}
      </button>
    </div>
  );
}

export function SubmitButton({ pending, children }: { pending: boolean; children: ReactNode }) {
  return (
    <button
      type="submit"
      disabled={pending}
      className="flex w-full items-center justify-center gap-2 rounded-xl bg-foreground px-4 py-3 text-[15px] font-medium text-background transition-opacity hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-60"
    >
      {pending && (
        <span className="size-4 animate-spin rounded-full border-2 border-background/30 border-t-background" />
      )}
      {children}
    </button>
  );
}

export function FormAlert({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-xl border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
      {message}
    </p>
  );
}
