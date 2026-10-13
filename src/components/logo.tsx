import { SITE_NAME } from "@/lib/site";

export function LogoMark({ className = "size-8" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <rect width="32" height="32" rx="9" className="fill-foreground" />
      {/* A question mark resolving into a check: problem → solution */}
      <path
        d="M11.5 12.2a4.5 4.5 0 1 1 6.6 4c-1.3.7-2.1 1.5-2.1 2.8"
        fill="none"
        strokeWidth="2.4"
        strokeLinecap="round"
        className="stroke-background"
      />
      <path
        d="M12.5 22.5l2.6 2.6 5.4-5.6"
        fill="none"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="stroke-gold-bright"
      />
    </svg>
  );
}

export function Logo() {
  return (
    <span className="flex items-center gap-2.5">
      <LogoMark />
      <span className="text-[17px] font-semibold tracking-tight">{SITE_NAME}</span>
    </span>
  );
}
