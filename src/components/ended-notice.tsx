"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { EndReason } from "@/lib/session";

// NFR-10: say what happened and what to do next, without revealing detection rules.
const COPY: Partial<Record<EndReason, { title: string; body: string; cta?: { href: string; label: string } }>> = {
  LOCKED: {
    title: "Your account is locked",
    body: "Your account was used on another device, so it was locked and every session was logged out.",
    cta: { href: "/locked", label: "What to do next" },
  },
  BANNED: {
    title: "Your account is disabled",
    body: "This account can no longer be used. Contact support if you think this is a mistake.",
    cta: { href: "/locked", label: "Contact support" },
  },
  IP: {
    title: "You were logged out",
    body: "Your network changed to one we don't allow (like a VPN or proxy). Turn it off and log in again.",
    cta: { href: "/login", label: "Log in again" },
  },
  DEVICE_RESET: {
    title: "You were logged out",
    body: "Your registered device was reset by support. The next device you log in from becomes your device.",
    cta: { href: "/login", label: "Log in" },
  },
  PASSWORD_RESET: {
    title: "You were logged out",
    body: "Your password was changed. Log in again from your registered browser.",
    cta: { href: "/login", label: "Log in" },
  },
  REUSE: {
    title: "You were logged out",
    body: "We noticed something unusual with your session and ended it to protect your account. Log in again.",
    cta: { href: "/login", label: "Log in" },
  },
};

export function EndedNotice({ reason }: { reason: EndReason }) {
  const router = useRouter();
  // false during server render, true in the browser
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const copy = COPY[reason];
  if (!mounted || !copy) return null;

  // Portal to <body>: the navbar's backdrop blur would otherwise trap position:fixed.
  return createPortal(
    <div
      role="status"
      className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-md items-start gap-3 rounded-2xl border-2 border-foreground bg-card p-4 shadow-[5px_5px_0_var(--foreground)]"
    >
      <span aria-hidden="true" className="text-2xl">
        🔒
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{copy.title}</p>
        <p className="mt-0.5 text-sm text-muted">{copy.body}</p>
        <div className="mt-3 flex gap-2">
          {copy.cta && (
            <Link
              href={copy.cta.href}
              className="rounded-full bg-foreground px-3.5 py-1.5 text-sm font-medium text-background hover:opacity-85"
            >
              {copy.cta.label}
            </Link>
          )}
          <button
            type="button"
            onClick={() => {
              document.cookie = "sdal_ended=; Max-Age=0; path=/";
              router.refresh();
            }}
            className="rounded-full border border-border px-3.5 py-1.5 text-sm font-medium hover:bg-subtle"
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
