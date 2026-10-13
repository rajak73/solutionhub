"use client";

import { useState, type ReactNode } from "react";

type Card = { id: string; tag: string; emoji: string; tone: string; body: ReactNode };

const CARDS: Card[] = [
  {
    id: "problem",
    tag: "The problem",
    emoji: "🧩",
    tone: "bg-pink-soft border-pink/30 [--accent:var(--pink)]",
    body: (
      <>
        <p className="text-lg font-semibold leading-snug">Merge Overlapping Intervals</p>
        <p className="mt-2 text-sm text-muted">
          Given a list of <code className="font-mono">[start, end]</code> pairs, merge every pair that overlaps.
        </p>
        <div className="mt-4 rounded-xl bg-card/80 p-3 font-mono text-[12.5px] leading-6">
          <div>
            <span className="text-muted">in </span> [[1,3],[2,6],[8,10]]
          </div>
          <div>
            <span className="text-muted">out</span> [[1,6],[8,10]]
          </div>
        </div>
      </>
    ),
  },
  {
    id: "explanation",
    tag: "The explanation",
    emoji: "💡",
    tone: "bg-sky-soft border-sky/30 [--accent:var(--sky)]",
    body: (
      <ol className="space-y-2.5 text-sm">
        {[
          "Sort the intervals by start, so overlapping ones sit side by side.",
          "Walk through them one by one.",
          "Overlaps the last one? Stretch its end. Otherwise, start a new one.",
        ].map((step, i) => (
          <li key={i} className="flex gap-2.5">
            <span className="grid size-6 shrink-0 place-items-center rounded-full bg-sky font-mono text-xs font-semibold text-white">
              {i + 1}
            </span>
            <span className="pt-0.5">{step}</span>
          </li>
        ))}
      </ol>
    ),
  },
  {
    id: "golden",
    tag: "Golden solution",
    emoji: "⭐",
    tone: "bg-gold-soft border-gold/40 [--accent:var(--gold)]",
    body: (
      <>
        <pre className="overflow-x-auto rounded-xl bg-[#17150f] p-3.5 font-mono text-[12px] leading-[1.65] text-[#f3efe6]">
          <code>{`intervals.sort(key=lambda x: x[0])
merged = []
for s, e in intervals:
    if merged and s <= merged[-1][1]:
        merged[-1][1] = max(merged[-1][1], e)
    else:
        merged.append([s, e])`}</code>
        </pre>
        <p className="mt-3 flex items-center gap-2 text-sm font-medium">
          <span className="grid size-5 place-items-center rounded-full bg-mint text-[11px] text-white">✓</span>
          Passes every test
        </p>
      </>
    ),
  },
];

// Where each card sits, from front (0) to back (2).
const SLOTS = [
  "z-30 translate-x-0 translate-y-0 -rotate-2 scale-100",
  "z-20 translate-x-4 -translate-y-5 rotate-3 scale-[0.96] opacity-90",
  "z-10 translate-x-8 -translate-y-10 rotate-[8deg] scale-[0.92] opacity-75",
];

export function CardStack() {
  // order[0] is the card currently in front
  const [order, setOrder] = useState([0, 1, 2]);
  const next = () => setOrder(([a, b, c]) => [b, c, a]);

  return (
    <div className="relative mx-auto w-full max-w-md pt-12 pr-8">
      <div className="relative h-[330px]">
        {CARDS.map((card, i) => {
          const slot = order.indexOf(i);
          const front = slot === 0;
          return (
            <div
              key={card.id}
              role="button"
              onClick={next}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  next();
                }
              }}
              tabIndex={front ? 0 : -1}
              aria-hidden={!front}
              aria-label={front ? `${card.tag}. Show next card` : undefined}
              className={`absolute inset-0 flex flex-col rounded-3xl border-2 p-6 text-left shadow-[0_18px_40px_-20px_rgba(23,21,15,0.45)] transition-all duration-500 ease-[cubic-bezier(0.2,0.9,0.3,1.2)] ${card.tone} ${SLOTS[slot]} ${
                front ? "cursor-pointer hover:-translate-y-1 hover:rotate-0" : "pointer-events-none"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-2 rounded-full bg-card px-3 py-1 text-sm font-semibold text-[var(--accent)]">
                  <span aria-hidden="true">{card.emoji}</span>
                  {card.tag}
                </span>
                <span className="font-mono text-xs text-muted">
                  {i + 1}/{CARDS.length}
                </span>
              </div>
              <div className="mt-5 min-w-0">{card.body}</div>
            </div>
          );
        })}
      </div>
      <p className="mt-6 text-center text-sm text-muted">
        <span className="inline-block animate-wave" aria-hidden="true">
          👆
        </span>{" "}
        Tap the card to flip through
      </p>
    </div>
  );
}
