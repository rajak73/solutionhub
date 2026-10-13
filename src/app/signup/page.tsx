import type { Metadata } from "next";
import { AuthShell } from "@/components/auth-shell";
import { SignupForm } from "./signup-form";

export const metadata: Metadata = { title: "Create account" };

export default function SignupPage() {
  return (
    <AuthShell
      title="Create your account"
      subtitle="Get every problem with its explanation and golden solution."
      footer={{ text: "Already have an account?", linkText: "Log in", href: "/login" }}
    >
      <SignupForm />
    </AuthShell>
  );
}
