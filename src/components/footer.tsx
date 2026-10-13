import Link from "next/link";
import { Logo } from "./logo";
import { SITE_NAME, SITE_TAGLINE } from "@/lib/site";

async function CurrentYear() {
  "use cache";
  return <>{new Date().getFullYear()}</>;
}

export function Footer() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-10 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex flex-col gap-2">
          <Logo />
          <p className="text-sm text-muted">{SITE_TAGLINE}</p>
        </div>
        <div className="flex flex-col gap-3 text-sm text-muted sm:items-end">
          <nav className="flex gap-5">
            <Link href="/#how-it-works" className="hover:text-foreground">
              How it works
            </Link>
            <Link href="/login" className="hover:text-foreground">
              Log in
            </Link>
            <Link href="/request-access" className="hover:text-foreground">
              Request access
            </Link>
          </nav>
          <p>
            © <CurrentYear /> {SITE_NAME}. All rights reserved.
          </p>
        </div>
      </div>
    </footer>
  );
}
