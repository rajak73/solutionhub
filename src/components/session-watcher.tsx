"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** FR-23: listens for this session being revoked and leaves the page right away. */
export function SessionWatcher() {
  const router = useRouter();
  useEffect(() => {
    const source = new EventSource("/api/session/events");
    source.addEventListener("ended", (e) => {
      source.close();
      const reason = (e as MessageEvent<string>).data;
      if (reason === "LOCKED" || reason === "BANNED") router.push("/locked");
      // Re-render server components too, so the header shows the logged-out state.
      router.refresh();
    });
    return () => source.close();
  }, [router]);
  return null;
}
