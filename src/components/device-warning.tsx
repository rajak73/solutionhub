import Link from "next/link";

// BRD §10: warn before login that any other browser locks the account.
export function DeviceWarning({ setup = false }: { setup?: boolean }) {
  return (
    <div className="flex gap-3 rounded-xl border border-gold/40 bg-gold-soft p-3.5 text-[13px] leading-relaxed">
      <span aria-hidden="true" className="text-base">
        🔐
      </span>
      <p>
        {setup ? (
          <>
            <strong>This browser becomes your only device.</strong> Use the browser you&apos;ll keep using (not a
            private window). Logging in from any other browser or device will lock your account.{" "}
          </>
        ) : (
          <>
            <strong>Use only your registered browser.</strong> Logging in elsewhere will lock your account.{" "}
          </>
        )}
        <Link href="/privacy" className="font-medium underline underline-offset-2">
          How this works
        </Link>
      </p>
    </div>
  );
}
