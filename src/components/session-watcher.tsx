"use client";

import { useEffect } from "react";

/**
 * FR-23: listens for force_logout and leaves the page right away. A forced logout is a
 * security event, so it does a full page load: nothing from the old session stays on screen.
 */
export function SessionWatcher() {
  useEffect(() => {
    const source = new EventSource("/api/auth/ws");
    source.addEventListener("force_logout", (e) => {
      source.close();
      const reason = (e as MessageEvent<string>).data;
      if (reason === "LOCKED" || reason === "BANNED") window.location.replace(new URL("/locked", window.location.origin));
      else window.location.reload();
    });
    // The server refused the channel (e.g. the session ended while this tab sat idle and the
    // reconnect came from a blocked network): reload so the page shows the real state.
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) window.location.reload();
    };
    return () => source.close();
  }, []);
  return null;
}
