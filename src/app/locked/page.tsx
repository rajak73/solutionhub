import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { SupportEmail } from "@/components/support-email";
import { LockReason } from "./lock-reason";
import { UnlockRequestForm } from "./unlock-request-form";

export const metadata: Metadata = { title: "Account locked" };

export default function LockedPage() {
  return (
    <div className="relative flex flex-1 justify-center px-4 py-12 sm:py-16">
      <div
        aria-hidden="true"
        className="absolute inset-x-0 top-0 -z-10 h-80 bg-[radial-gradient(50%_70%_at_50%_0%,var(--pink-soft),transparent)]"
      />
      <div className="w-full max-w-lg">
        <div className="text-center">
          <span aria-hidden="true" className="text-5xl">
            🔒
          </span>
          <h1 className="mt-4 text-3xl font-bold tracking-tight">Account locked</h1>
          <p className="mx-auto mt-3 max-w-md text-muted">
            Each account works on only one device. Your account was used on a device that isn&apos;t the registered
            one, so it was locked and every session was logged out.
          </p>
          <LockReason />
        </div>

        <ol className="mt-8 space-y-3 rounded-2xl border-2 border-foreground bg-card p-6 text-[15px] shadow-[5px_5px_0_var(--foreground)]">
          <li className="flex gap-3">
            <Step n={1} />
            <span>Send an unlock request below. Tell us which device you use and what happened.</span>
          </li>
          <li className="flex gap-3">
            <Step n={2} />
            <span>An admin reviews it, usually within a day. We&apos;ll email you when it&apos;s unlocked.</span>
          </li>
          <li className="flex gap-3">
            <Step n={3} />
            <span>After that, log in only from your registered browser, never from other browsers or private windows.</span>
          </li>
        </ol>

        <div className="mt-8 rounded-2xl border border-border bg-card p-6 sm:p-8">
          <h2 className="text-lg font-semibold">Request an unlock</h2>
          <UnlockRequestForm />
        </div>

        <p className="mt-6 text-center text-sm text-muted">
          Questions? Write to{" "}
          <Suspense fallback="our support team">
            <SupportEmail subject="Locked account" className="font-medium text-foreground underline underline-offset-2" />
          </Suspense>
          .
        </p>
        <p className="mt-3 text-center text-sm text-muted">
          <Link href="/" className="font-medium text-foreground underline-offset-4 hover:underline">
            Back to home
          </Link>
        </p>
      </div>
    </div>
  );
}

function Step({ n }: { n: number }) {
  return (
    <span className="grid size-6 shrink-0 place-items-center rounded-full bg-foreground text-xs font-bold text-background">
      {n}
    </span>
  );
}
