import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Network not allowed" };

// FR-02 / NFR-10: says what happened and what to do, without revealing detection rules.
export default function BlockedPage() {
  return (
    <div className="flex flex-1 items-center justify-center px-4 py-16">
      <div className="w-full max-w-md text-center">
        <span aria-hidden="true" className="text-5xl">
          🛑
        </span>
        <h1 className="mt-4 text-3xl font-bold tracking-tight">Login is not allowed from this network</h1>
        <p className="mt-3 text-muted">
          For account security, logging in through VPNs, proxies, Tor or hosting networks isn&apos;t allowed.
        </p>
        <ul className="mt-6 space-y-2 rounded-2xl border-2 border-foreground bg-card p-5 text-left text-[15px] shadow-[5px_5px_0_var(--foreground)]">
          <li>1. Turn off any VPN, proxy or &quot;private relay&quot;.</li>
          <li>2. Use your normal home, mobile or office internet.</li>
          <li>3. Try again.</li>
        </ul>
        <div className="mt-8 flex flex-col justify-center gap-3 sm:flex-row">
          <Link href="/login" className="rounded-xl bg-foreground px-5 py-3 font-medium text-background hover:opacity-85">
            Try again
          </Link>
          <a
            href="mailto:support@example.com?subject=Network%20blocked%20at%20login"
            className="rounded-xl border border-border px-5 py-3 font-medium hover:bg-subtle"
          >
            Report a problem
          </a>
        </div>
      </div>
    </div>
  );
}
