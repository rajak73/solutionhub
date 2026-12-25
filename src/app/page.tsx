import Link from "next/link";
import { SITE_NAME } from "@/lib/site";

const STEPS = [
  { emoji: "🆔", title: "Start a task", body: "Enter the Task ID, pick a template and paste the brief. An existing Task ID reopens its history.", tone: "bg-violet-soft" },
  { emoji: "✍️", title: "Watch the AI draft", body: "Claude drafts in the background and streams it to the page. Leave and come back; it keeps going.", tone: "bg-sky-soft" },
  { emoji: "🧑‍🏫", title: "Write your response", body: "The draft is a starting point. Paste or write the answer you will stand behind.", tone: "bg-pink-soft" },
  { emoji: "🔍", title: "Get it reviewed", body: "A second model checks your response against the brief and the draft. Revise and resubmit as often as you like.", tone: "bg-gold-soft" },
];

const SAFEGUARDS = [
  { emoji: "📱", title: "One account, one device", body: "Accounts are created by an admin and work on one registered browser. Using one anywhere else locks it." },
  { emoji: "🛡️", title: "No VPNs or proxies", body: "Logins from VPNs, proxies, Tor and data centres are refused." },
  { emoji: "🙈", title: "Your work stays yours", body: "Only you see your tasks, drafts, responses and private notes." },
  { emoji: "📊", title: "Spend under control", body: "Daily task limits, a monthly AI budget and a log of every AI call." },
];

const button = "inline-flex items-center justify-center rounded-2xl border-2 border-foreground px-6 py-3.5 text-base font-semibold transition-all";

export default function Home() {
  return (
    <>
      <section className="relative isolate overflow-hidden">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
          <div className="absolute -top-24 -left-24 size-72 rounded-full bg-pink-soft blur-3xl" />
          <div className="absolute top-40 -right-20 size-80 rounded-full bg-sky-soft blur-3xl" />
        </div>
        <div className="mx-auto max-w-3xl animate-pop px-4 pt-16 pb-20 text-center sm:px-6 md:pt-24">
          <p className="inline-flex rounded-full border-2 border-foreground bg-card px-3.5 py-1 text-sm font-semibold shadow-[3px_3px_0_var(--foreground)]">
            Invite-only workspace for subject experts
          </p>
          <h1 className="mt-7 text-[2.6rem] leading-[1.05] font-bold tracking-tight sm:text-6xl">
            Your expertise.{" "}
            <span className="font-serif text-[1.1em] font-normal italic">Claude&apos;s</span> first draft.
          </h1>
          <p className="mx-auto mt-7 max-w-xl text-lg leading-relaxed text-muted">
            In {SITE_NAME} you enter a Task ID and its brief, Claude drafts it while you watch, you write the final response, and a
            second model reviews it before you hand it in.
          </p>
          <div className="mt-9 flex flex-col justify-center gap-3 sm:flex-row">
            <Link href="/request-access" className={`${button} bg-gold-bright text-[#17150f] shadow-[4px_4px_0_var(--foreground)] hover:translate-x-[2px] hover:translate-y-[2px] hover:shadow-[2px_2px_0_var(--foreground)]`}>
              Request access →
            </Link>
            <Link href="/login" className={`${button} bg-card hover:bg-subtle`}>
              Log in
            </Link>
          </div>
        </div>
      </section>

      <section id="how-it-works" className="scroll-mt-20 border-y-2 border-dashed border-border bg-card">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <h2 className="text-center text-3xl font-bold tracking-tight sm:text-5xl">From Task ID to reviewed answer</h2>
          <ol className="mt-14 grid gap-10 sm:grid-cols-2 lg:grid-cols-4 lg:gap-6">
            {STEPS.map((s, i) => (
              <li key={s.title} className="text-center">
                <span aria-hidden="true" className={`relative mx-auto grid size-20 place-items-center rounded-full border-2 border-foreground text-4xl ${s.tone}`}>
                  {s.emoji}
                  <span className="absolute -top-1 -right-1 grid size-7 place-items-center rounded-full bg-foreground text-xs font-bold text-background">{i + 1}</span>
                </span>
                <h3 className="mt-5 text-lg font-bold tracking-tight">{s.title}</h3>
                <p className="mt-1.5 text-muted">{s.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section id="security" className="scroll-mt-20">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6">
          <h2 className="text-center text-3xl font-bold tracking-tight sm:text-5xl">Locked down by design</h2>
          <div className="mt-14 grid gap-5 sm:grid-cols-2">
            {SAFEGUARDS.map((s) => (
              <div key={s.title} className="flex items-start gap-5 rounded-3xl border-2 border-foreground bg-card p-7">
                <span aria-hidden="true" className="text-4xl">
                  {s.emoji}
                </span>
                <div>
                  <h3 className="text-xl font-bold tracking-tight">{s.title}</h3>
                  <p className="mt-2 leading-relaxed text-foreground/75">{s.body}</p>
                </div>
              </div>
            ))}
          </div>
          <p className="mt-14 text-center text-muted">
            Accounts are set up by our team.{" "}
            <Link href="/request-access" className="font-semibold text-foreground underline underline-offset-4">
              Request access
            </Link>{" "}
            or{" "}
            <Link href="/login" className="font-semibold text-foreground underline underline-offset-4">
              log in
            </Link>
            .
          </p>
        </div>
      </section>
    </>
  );
}
