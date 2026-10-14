import Link from "next/link";
import { getCurrentSession, getEndedNotice } from "@/lib/session";
import { EndedNotice } from "./ended-notice";
import { SessionWatcher } from "./session-watcher";

export async function UserMenu() {
  const user = await getCurrentSession();

  if (!user) {
    const ended = await getEndedNotice();
    return (
      <div className="flex items-center gap-1.5 sm:gap-2">
        {ended && <EndedNotice reason={ended} />}
        <Link
          href="/login"
          className="rounded-full px-3.5 py-2 text-sm font-medium text-foreground/80 transition-colors hover:bg-subtle hover:text-foreground"
        >
          Log in
        </Link>
        <Link
          href="/request-access"
          className="rounded-full bg-foreground px-4 py-2 text-sm font-medium text-background transition-opacity hover:opacity-85"
        >
          Request access
        </Link>
      </div>
    );
  }

  const firstName = user.name.split(" ")[0];
  return (
    <div className="flex items-center gap-2 sm:gap-3">
      <SessionWatcher />
      <Link
        href="/tasks"
        className="rounded-full bg-gold-soft px-3 py-1.5 text-sm font-semibold text-gold transition-opacity hover:opacity-85"
      >
        My tasks
      </Link>
      {user.role === "ADMIN" && (
        <Link
          href="/admin"
          className="rounded-full bg-violet-soft px-3 py-1.5 text-sm font-semibold text-violet transition-opacity hover:opacity-85"
        >
          Admin
        </Link>
      )}
      <span className="flex items-center gap-2 text-sm">
        <span
          className="grid size-8 place-items-center rounded-full bg-gold-soft text-sm font-semibold text-gold"
          aria-hidden="true"
        >
          {firstName.charAt(0).toUpperCase()}
        </span>
        <span className="hidden max-w-32 truncate font-medium sm:inline">Hi, {firstName}</span>
      </span>
      {/* Plain form POST: works without JavaScript; the route redirects back home. */}
      <form action="/api/auth/logout" method="post">
        <button
          type="submit"
          className="rounded-full border border-border px-3.5 py-1.5 text-sm font-medium text-foreground/80 transition-colors hover:bg-subtle hover:text-foreground"
        >
          Log out
        </button>
      </form>
    </div>
  );
}
