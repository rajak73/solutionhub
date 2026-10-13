import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthShell } from "@/components/auth-shell";
import { TokenGate } from "./token-gate";

export const metadata: Metadata = { title: "Set your password" };

export default function SetPasswordPage(props: PageProps<"/set-password">) {
  return (
    <AuthShell title="Set your password" subtitle="Choose a password to activate your account.">
      <Suspense fallback={<p className="text-center text-muted">Checking your link…</p>}>
        <TokenGate searchParams={props.searchParams} purpose="SET" />
      </Suspense>
    </AuthShell>
  );
}
