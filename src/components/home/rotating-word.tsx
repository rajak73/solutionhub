"use client";

import { useEffect, useState } from "react";

export function RotatingWord({ words, interval = 2200 }: { words: string[]; interval?: number }) {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setIndex((i) => (i + 1) % words.length), interval);
    return () => clearInterval(id);
  }, [words.length, interval]);

  return (
    <span className="relative inline-flex overflow-hidden pb-[0.12em] align-bottom">
      {/* key change replays the entrance animation for each new word */}
      <span key={words[index]} className="inline-block animate-word-in">
        {words[index]}
      </span>
    </span>
  );
}
