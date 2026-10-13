import Link from "next/link";
import { Suspense } from "react";
import { Logo } from "./logo";
import { UserMenu } from "./user-menu";

const NAV_LINKS = [
  { href: "/#subjects", label: "Subjects" },
  { href: "/#inside", label: "What's inside" },
  { href: "/#how-it-works", label: "How it works" },
  { href: "/#why", label: "Why us" },
];

export function Navbar() {
  return (
    <header className="sticky top-0 z-40 border-b border-border/80 bg-background/80 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
        <Link href="/" className="shrink-0" aria-label="Home">
          <Logo />
        </Link>

        <nav className="hidden items-center gap-8 text-sm text-muted md:flex">
          {NAV_LINKS.map((link) => (
            <Link key={link.href} href={link.href} className="transition-colors hover:text-foreground">
              {link.label}
            </Link>
          ))}
        </nav>

        {/* Reads the session cookie, so it streams in after the static shell. */}
        <Suspense fallback={<div className="h-9 w-36 animate-pulse rounded-full bg-subtle" />}>
          <UserMenu />
        </Suspense>
      </div>
    </header>
  );
}
