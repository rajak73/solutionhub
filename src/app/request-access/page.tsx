import type { Metadata } from "next";
import { AuthShell } from "@/components/auth-shell";
import { captchaClientConfig } from "@/lib/captcha";
import { config } from "@/lib/config";
import { RequestAccessForm } from "./request-access-form";

export const metadata: Metadata = { title: "Request access" };

export default function RequestAccessPage() {
  return (
    <AuthShell
      wide
      title="Request access"
      subtitle="Accounts are created by our team. Tell us who you are and we'll email you once you're approved."
      footer={{ text: "Already have an account?", linkText: "Log in", href: "/login" }}
    >
      <RequestAccessForm captcha={captchaClientConfig()} mobileOtp={config.mobileOtpEnabled} />
    </AuthShell>
  );
}
