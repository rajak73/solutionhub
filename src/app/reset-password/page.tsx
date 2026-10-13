import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthShell } from "@/components/auth-shell";
import { TokenGate } from "../set-password/token-gate";

export const metadata: Metadata = { title: "Reset password" };

export default function ResetPasswordPage(props: PageProps<"/reset-password">) {
  return (
    <AuthShell title="Choose a new password" subtitle="Your registered device stays the same.">
      <Suspense fallback={<p className="text-center text-muted">Checking your link…</p>}>
        <TokenGate searchParams={props.searchParams} purpose="RESET" />
      </Suspense>
    </AuthShell>
  );
}
