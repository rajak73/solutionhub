import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { AuthShell } from "@/components/auth-shell";
import { captchaClientConfig } from "@/lib/captcha";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Log in" };

export default function LoginPage() {
  return (
    <AuthShell
      title="Welcome back"
      subtitle="Log in with your email (or username) and password."
      footer={{ text: "Don't have an account?", linkText: "Request access", href: "/request-access" }}
    >
      <Suspense fallback={<div className="h-80" />}>
        <RuntimeLoginForm />
      </Suspense>
    </AuthShell>
  );
}

// CAPTCHA settings come from the environment at request time, so one build works everywhere.
async function RuntimeLoginForm() {
  await connection();
  return <LoginForm captcha={captchaClientConfig()} />;
}
