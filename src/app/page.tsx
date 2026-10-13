import Link from "next/link";
import { CardStack } from "@/components/home/card-stack";
import { RotatingWord } from "@/components/home/rotating-word";
import { SITE_NAME } from "@/lib/site";
import { SUBJECTS, UPCOMING } from "@/lib/subjects";

export default function Home() {
  return (
    <>
      <Hero />
      <Marquee />
      <Subjects />
      <Inside />
      <HowItWorks />
      <Why />
      <FinalCta />
    </>
  );
}

function Hero() {
  return (
    <section className="relative isolate overflow-hidden">
      {/* playful background blobs */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10">
        <div className="absolute -top-24 -left-24 size-72 rounded-full bg-pink-soft blur-3xl" />
        <div className="absolute top-40 -right-20 size-80 rounded-full bg-sky-soft blur-3xl" />
        <div className="absolute -bottom-20 left-1/3 size-72 rounded-full bg-gold-soft blur-3xl" />
      </div>
      <Doodles />

      <div className="mx-auto grid max-w-6xl items-center gap-12 px-4 pt-14 pb-20 sm:px-6 md:pt-20 lg:grid-cols-[1.1fr_1fr] lg:gap-10 lg:pb-24 [&>*]:min-w-0">
        <div className="animate-pop">
          <p className="inline-flex items-center gap-2 rounded-full border-2 border-foreground bg-card px-3.5 py-1 text-sm font-semibold shadow-[3px_3px_0_var(--foreground)]">
            <span aria-hidden="true">✨</span> Every problem. Solved properly.
          </p>

          <h1 className="mt-7 text-[2.7rem] leading-[1.05] font-bold tracking-tight sm:text-6xl lg:text-[4.1rem]">
            Stuck on a{" "}
            <span className="relative inline-block text-pink">
              <RotatingWord words={["problem", "question", "bug", "puzzle", "doubt"]} />
            </span>
            ?
            <br />
            <span className="relative inline-block">
              We&apos;ve got the{" "}
              <span className="relative inline-block">
                <span className="relative z-10 font-serif text-[1.1em] font-normal italic">golden</span>
                <Squiggle className="absolute -bottom-1 left-0 z-0 w-full text-gold-bright" />
              </span>{" "}
              solution.
            </span>
          </h1>

          <p className="mt-7 max-w-xl text-lg leading-relaxed text-muted">
            {SITE_NAME} gives you every problem with a{" "}
            <Highlight className="bg-sky-soft">simple explanation</Highlight> and a{" "}
            <Highlight className="bg-gold-soft">golden solution</Highlight> that actually works. No confusion,
            no half answers.
          </p>

          <div className="mt-9 flex flex-col gap-3 sm:flex-row">
            <Link
              href="/request-access"
              className="group inline-flex items-center justify-center gap-2 rounded-2xl border-2 border-foreground bg-gold-bright px-6 py-3.5 text-base font-semibold text-[#17150f] shadow-[4px_4px_0_var(--foreground)] transition-all hover:translate-x-[2px] hover:translate-y-[2px] hover:shadow-[2px_2px_0_var(--foreground)]"
            >
              Request access
              <span aria-hidden="true" className="transition-transform group-hover:translate-x-1">
                →
              </span>
            </Link>
            <Link
              href="/#how-it-works"
              className="inline-flex items-center justify-center rounded-2xl border-2 border-foreground bg-card px-6 py-3.5 text-base font-semibold transition-colors hover:bg-subtle"
            >
              How it works
            </Link>
          </div>

          <div className="mt-8 flex flex-wrap items-center gap-2 text-sm font-medium">
            <Chip className="bg-pink-soft text-pink">🧩 Problem</Chip>
            <span aria-hidden="true" className="text-muted">→</span>
            <Chip className="bg-sky-soft text-sky">💡 Explanation</Chip>
            <span aria-hidden="true" className="text-muted">→</span>
            <Chip className="bg-gold-soft text-gold">⭐ Golden solution</Chip>
          </div>
        </div>

        <div className="animate-pop [animation-delay:150ms]">
          <CardStack />
        </div>
      </div>
    </section>
  );
}

const MARQUEE_ITEMS = [
  "🧩 Clear problems",
  "💡 Easy explanations",
  "⭐ Golden solutions",
  "✅ Tested answers",
  "🧠 Learn the why",
  "🚀 Level up daily",
];

function Marquee() {
  return (
    <div className="relative z-10 -my-4 overflow-hidden py-4">
      <div className="-mx-8 -rotate-1 overflow-hidden border-y-2 border-foreground bg-foreground py-3.5 text-background">
      <div className="flex w-max animate-marquee gap-10 whitespace-nowrap text-lg font-semibold">
        {/* two copies so the loop is seamless */}
        {[...MARQUEE_ITEMS, ...MARQUEE_ITEMS].map((item, i) => (
          <span key={i} className="flex items-center gap-10" aria-hidden={i >= MARQUEE_ITEMS.length}>
            {item}
            <span className="text-gold-bright">✦</span>
          </span>
        ))}
      </div>
      </div>
    </div>
  );
}

function Subjects() {
  return (
    <section id="subjects" className="scroll-mt-20">
      <div className="mx-auto max-w-6xl px-4 pt-24 sm:px-6 md:pt-32">
        <SectionHeading emoji="📚" eyebrow="Subjects" title="Start with these four" />

        <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {SUBJECTS.map((s) => (
            <article
              key={s.slug}
              className={`group relative flex flex-col rounded-3xl border-2 border-foreground p-6 shadow-[5px_5px_0_var(--foreground)] transition-all duration-300 hover:-translate-y-2 hover:shadow-[7px_9px_0_var(--foreground)] ${s.tone}`}
            >
              <span className="absolute top-5 right-5 inline-flex items-center gap-1.5 rounded-full bg-card px-2.5 py-0.5 text-xs font-semibold text-mint">
                <span className="size-1.5 animate-pulse rounded-full bg-mint" />
                Live
              </span>
              <span
                aria-hidden="true"
                className="grid size-16 place-items-center rounded-2xl border-2 border-foreground bg-card text-4xl transition-transform duration-300 group-hover:scale-110 group-hover:-rotate-6"
              >
                {s.emoji}
              </span>
              <h3 className="mt-5 text-2xl font-bold tracking-tight">{s.name}</h3>
              <p className="mt-2 text-foreground/75">{s.blurb}</p>
              <ul className="mt-5 flex flex-wrap gap-1.5">
                {s.topics.map((t) => (
                  <li key={t} className={`rounded-full bg-card px-2.5 py-0.5 text-xs font-medium ${s.accent}`}>
                    {t}
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>

        <div className="mt-16 flex items-center gap-4">
          <h3 className="shrink-0 text-xl font-bold tracking-tight">
            <span aria-hidden="true">🚧</span> Upcoming projects
          </h3>
          <span aria-hidden="true" className="h-0.5 flex-1 border-t-2 border-dashed border-foreground/20" />
        </div>
        <div className="mt-6 grid gap-5 md:grid-cols-2">
          {UPCOMING.map((p) => (
            <article
              key={p.slug}
              className="group relative flex items-center gap-5 overflow-hidden rounded-3xl border-2 border-dashed border-foreground/40 bg-card p-6 transition-colors hover:border-foreground"
            >
              <span
                aria-hidden="true"
                className="grid size-16 shrink-0 place-items-center rounded-2xl bg-subtle text-4xl grayscale-[40%] transition-all duration-300 group-hover:rotate-6 group-hover:grayscale-0"
              >
                {p.emoji}
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="text-xl font-bold tracking-tight">{p.name}</h4>
                  <span className="rounded-full bg-gold-soft px-2.5 py-0.5 text-xs font-semibold text-gold">
                    Coming soon
                  </span>
                </div>
                <p className="mt-1.5 text-muted">{p.blurb}</p>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

const PILLARS = [
  {
    emoji: "🧩",
    title: "The problem",
    body: "Written so clearly you know exactly what's asked, with examples and the tricky edge cases.",
    tone: "bg-pink-soft",
    accent: "text-pink",
    tilt: "md:-rotate-2",
  },
  {
    emoji: "💡",
    title: "The explanation",
    body: "Step by step, in plain words. You see how to think about it, not just the final answer.",
    tone: "bg-sky-soft",
    accent: "text-sky",
    tilt: "md:rotate-1",
  },
  {
    emoji: "⭐",
    title: "The golden solution",
    body: "A clean, correct solution that has been checked against every test before it goes live.",
    tone: "bg-gold-soft",
    accent: "text-gold",
    tilt: "md:-rotate-1",
  },
];

function Inside() {
  return (
    <section id="inside" className="scroll-mt-20">
      <div className="mx-auto max-w-6xl px-4 pt-24 pb-20 sm:px-6 md:pt-32">
        <SectionHeading emoji="🎁" eyebrow="What's inside" title="Every problem comes as a 3-in-1 pack" />
        <div className="mt-14 grid gap-6 md:grid-cols-3">
          {PILLARS.map((p, i) => (
            <article
              key={p.title}
              className={`group rounded-3xl border-2 border-foreground p-7 shadow-[5px_5px_0_var(--foreground)] transition-all duration-300 hover:-translate-y-2 hover:rotate-0 hover:shadow-[8px_10px_0_var(--foreground)] ${p.tone} ${p.tilt}`}
            >
              <div className="flex items-start justify-between">
                <span
                  aria-hidden="true"
                  className="grid size-16 place-items-center rounded-2xl border-2 border-foreground bg-card text-4xl transition-transform duration-300 group-hover:scale-110 group-hover:-rotate-6"
                >
                  {p.emoji}
                </span>
                <span className={`font-mono text-sm font-semibold ${p.accent}`}>0{i + 1}</span>
              </div>
              <h3 className="mt-6 text-2xl font-bold tracking-tight">{p.title}</h3>
              <p className="mt-3 leading-relaxed text-foreground/75">{p.body}</p>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

const STEPS = [
  { emoji: "👀", title: "Pick a problem", body: "Find one by topic or level.", tone: "bg-violet-soft" },
  { emoji: "✍️", title: "Try it yourself", body: "Give it your best shot first.", tone: "bg-pink-soft" },
  { emoji: "💡", title: "Read the explanation", body: "Understand the thinking, step by step.", tone: "bg-sky-soft" },
  { emoji: "🏆", title: "Check the golden one", body: "Compare and see what you nailed.", tone: "bg-gold-soft" },
];

function HowItWorks() {
  return (
    <section id="how-it-works" className="scroll-mt-20 border-y-2 border-dashed border-border bg-card">
      <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6 md:py-28">
        <SectionHeading emoji="🛠️" eyebrow="How it works" title="Stuck to solved in 4 easy steps" />
        <ol className="relative mt-14 grid gap-10 sm:grid-cols-2 lg:grid-cols-4 lg:gap-6">
          {/* dashed path connecting the steps on wide screens */}
          <span
            aria-hidden="true"
            className="absolute top-10 right-[12%] left-[12%] hidden border-t-2 border-dashed border-foreground/25 lg:block"
          />
          {STEPS.map((s, i) => (
            <li key={s.title} className="group relative text-center">
              <span
                aria-hidden="true"
                className={`relative mx-auto grid size-20 place-items-center rounded-full border-2 border-foreground text-4xl transition-transform duration-300 group-hover:-translate-y-1.5 group-hover:rotate-12 ${s.tone}`}
              >
                {s.emoji}
                <span className="absolute -top-1 -right-1 grid size-7 place-items-center rounded-full bg-foreground text-xs font-bold text-background">
                  {i + 1}
                </span>
              </span>
              <h3 className="mt-5 text-lg font-bold tracking-tight">{s.title}</h3>
              <p className="mt-1.5 text-muted">{s.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

const REASONS = [
  {
    emoji: "✅",
    title: "Tested, not guessed",
    body: "Every golden solution is checked before it's published. If it says golden, it works.",
    className: "bg-mint-soft md:col-span-2",
  },
  {
    emoji: "🧠",
    title: "Learn the why",
    body: "Explanations teach the idea behind it, so the next problem feels easy.",
    className: "bg-violet-soft",
  },
  {
    emoji: "🗂️",
    title: "Neatly organized",
    body: "Sorted by topic and level, so you always know what to do next.",
    className: "bg-sky-soft",
  },
  {
    emoji: "📱",
    title: "Your own account",
    body: "Accounts are set up by our team and work on your one registered device, so your access stays yours.",
    className: "bg-pink-soft md:col-span-2",
  },
];

function Why() {
  return (
    <section id="why" className="scroll-mt-20">
      <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6 md:py-28">
        <SectionHeading emoji="💛" eyebrow="Why you'll love it" title="Made for understanding, not mugging up" />
        <div className="mt-14 grid gap-5 md:grid-cols-3">
          {REASONS.map((r) => (
            <div
              key={r.title}
              className={`group flex items-start gap-5 rounded-3xl border-2 border-foreground p-7 transition-transform duration-300 hover:-translate-y-1 ${r.className}`}
            >
              <span
                aria-hidden="true"
                className="text-4xl transition-transform duration-300 group-hover:scale-125 group-hover:rotate-12"
              >
                {r.emoji}
              </span>
              <div>
                <h3 className="text-xl font-bold tracking-tight">{r.title}</h3>
                <p className="mt-2 leading-relaxed text-foreground/75">{r.body}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function FinalCta() {
  return (
    <section>
      <div className="mx-auto max-w-6xl px-4 pb-24 sm:px-6">
        <div className="relative overflow-hidden rounded-[2rem] border-2 border-foreground bg-gold-bright px-6 py-16 text-center text-[#17150f] shadow-[8px_8px_0_var(--foreground)] sm:px-12 md:py-20">
          <span aria-hidden="true" className="absolute top-6 left-[8%] animate-float text-4xl [--r:-12deg]">
            🎉
          </span>
          <span aria-hidden="true" className="absolute right-[9%] bottom-8 animate-float-slow text-4xl [--r:10deg]">
            🚀
          </span>
          <span
            aria-hidden="true"
            className="absolute top-10 right-[14%] hidden animate-float-slow text-3xl [--r:8deg] sm:block"
          >
            ⭐
          </span>
          <span
            aria-hidden="true"
            className="absolute bottom-10 left-[14%] hidden animate-float text-3xl [--r:-6deg] sm:block"
          >
            💡
          </span>

          <h2 className="relative text-4xl font-bold tracking-tight sm:text-6xl">
            Ready to stop guessing?
          </h2>
          <p className="relative mx-auto mt-5 max-w-lg text-lg text-[#17150f]/75">
            Request access and get every problem with its explanation and golden solution.
          </p>
          <div className="relative mt-9 flex flex-col justify-center gap-3 sm:flex-row">
            <Link
              href="/request-access"
              className="inline-flex items-center justify-center rounded-2xl border-2 border-[#17150f] bg-[#17150f] px-7 py-3.5 text-base font-semibold text-white shadow-[4px_4px_0_rgba(23,21,15,0.35)] transition-transform hover:-translate-y-0.5"
            >
              Request access
            </Link>
            <Link
              href="/login"
              className="inline-flex items-center justify-center rounded-2xl border-2 border-[#17150f] bg-white/40 px-7 py-3.5 text-base font-semibold transition-colors hover:bg-white/60"
            >
              Log in
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---------- small pieces ---------- */

function SectionHeading({ emoji, eyebrow, title }: { emoji: string; eyebrow: string; title: string }) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <p className="inline-flex items-center gap-2 rounded-full bg-subtle px-3.5 py-1 text-sm font-semibold text-muted">
        <span aria-hidden="true">{emoji}</span>
        {eyebrow}
      </p>
      <h2 className="mt-4 text-3xl font-bold tracking-tight sm:text-5xl">{title}</h2>
    </div>
  );
}

function Chip({ className, children }: { className: string; children: React.ReactNode }) {
  return <span className={`rounded-full px-3 py-1 ${className}`}>{children}</span>;
}

function Highlight({ className, children }: { className: string; children: React.ReactNode }) {
  return (
    <span className={`rounded-md px-1.5 py-0.5 font-medium text-foreground [box-decoration-break:clone] ${className}`}>
      {children}
    </span>
  );
}

function Squiggle({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 12" preserveAspectRatio="none" className={`h-3 ${className}`} aria-hidden="true">
      <path
        d="M2 8c12-6 22-6 30 0s18 6 28 0 20-6 30 0 18 6 28 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
      />
    </svg>
  );
}

function Doodles() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 hidden md:block">
      <span className="absolute top-24 left-[46%] animate-float text-3xl [--r:-10deg]">✏️</span>
      <span className="absolute top-[62%] left-[3%] animate-float-slow text-2xl [--r:12deg]">❓</span>
      <span className="absolute right-[4%] bottom-16 animate-float text-2xl [--r:-8deg]">✨</span>
      <svg className="absolute top-16 right-[8%] size-10 animate-float-slow text-violet" viewBox="0 0 40 40">
        <path d="M20 2l4 14 14 4-14 4-4 14-4-14-14-4 14-4z" fill="currentColor" />
      </svg>
      <svg className="absolute bottom-10 left-[56%] size-8 animate-float text-mint" viewBox="0 0 32 32">
        <circle cx="16" cy="16" r="12" fill="none" stroke="currentColor" strokeWidth="4" />
      </svg>
    </div>
  );
}
