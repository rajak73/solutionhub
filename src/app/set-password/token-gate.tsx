import Link from "next/link";
import { config } from "@/lib/config";
import { passwordTokenStatus } from "@/lib/provisioning";
import { SetPasswordForm } from "./set-password-form";

/** Shared by set-password and reset-password: validates the link before showing the form. */
export async function TokenGate({
  searchParams,
  purpose,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
  purpose: "SET" | "RESET";
}) {
  const raw = (await searchParams).token;
  const token = typeof raw === "string" ? raw : "";
  const { state, email } = await passwordTokenStatus(token, purpose);

  if (state !== "VALID") {
    const copy = {
      EXPIRED:
        purpose === "SET"
          ? "This link has expired. Ask an admin to send you a new one."
          : "This reset link has expired. Request a new one.",
      USED: "This link has already been used. If you've set your password, just log in.",
      INVALID: "This link isn't valid. Check that you copied the whole link from the email.",
    }[state];
    return (
      <div role="alert" className="space-y-4 text-center">
        <span aria-hidden="true" className="text-5xl">
          ⌛
        </span>
        <p className="font-semibold">{state === "EXPIRED" ? "Link expired" : state === "USED" ? "Link already used" : "Invalid link"}</p>
        <p className="text-muted">{copy}</p>
        <Link href={purpose === "RESET" ? "/forgot-password" : "/login"} className="inline-block font-medium underline underline-offset-2">
          {purpose === "RESET" ? "Request a new reset link" : "Go to log in"}
        </Link>
      </div>
    );
  }
  return <SetPasswordForm token={token} email={email!} purpose={purpose} minLength={config.password.minLength} />;
}
