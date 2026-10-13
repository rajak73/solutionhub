import type { Metadata } from "next";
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
      <LoginForm captcha={captchaClientConfig()} />
    </AuthShell>
  );
}
