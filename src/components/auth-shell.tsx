import Link from "next/link";
import type { ReactNode } from "react";
import { LogoMark } from "./logo";

export function AuthShell({
  wide = false,
  title,
  subtitle,
  footer,
  children,
}: {
  title: string;
  subtitle: string;
  footer?: { text: string; linkText: string; href: string };
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="relative flex flex-1 items-start justify-center px-4 py-12 sm:items-center sm:py-16">
      <div
        aria-hidden="true"
        className="absolute inset-x-0 top-0 -z-10 h-80 bg-[radial-gradient(50%_70%_at_50%_0%,var(--gold-soft),transparent)]"
      />
      <div className={`w-full ${wide ? "max-w-lg" : "max-w-md"}`}>
        <div className="mb-8 flex flex-col items-center text-center">
          <LogoMark className="size-11" />
          <h1 className="mt-5 text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
          <p className="mt-2 text-muted">{subtitle}</p>
        </div>
        <div className="rounded-2xl border border-border bg-card p-6 shadow-[0_20px_50px_-30px_rgba(23,21,15,0.3)] sm:p-8">
          {children}
        </div>
        {footer && (
          <p className="mt-6 text-center text-sm text-muted">
            {footer.text}{" "}
            <Link href={footer.href} className="font-medium text-foreground underline-offset-4 hover:underline">
              {footer.linkText}
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}
