import { COOKIE, cookieValue } from "@/lib/api";
import { subscribe } from "@/lib/redis";
import { readAccess, sessionEndReason } from "@/lib/session";

const FALLBACK_CHECK_MS = 15_000; // in case a pub/sub message is ever missed
const PING_MS = 20_000; // keeps proxies from closing an idle stream

/**
 * GET /auth/ws: the force_logout channel (FR-23, NFR-06). Server-Sent Events (allowed by
 * FR-23); revocations arrive through Redis pub/sub from whichever node made them, so the
 * browser hears about a lock in well under 5 seconds.
 */
export async function GET(request: Request) {
  const info = await readAccess(cookieValue(request, COOKIE.access));
  if (!info) return new Response("Unauthorized", { status: 401 });

  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const send = (chunk: string) => {
        if (!closed) controller.enqueue(encoder.encode(chunk));
      };
      const end = (reason: string) => {
        if (closed) return;
        send(`event: force_logout\ndata: ${reason}\n\n`);
        cleanup();
      };

      const unsubscribe = await subscribe(`revoke:${info.sid}`, (reason) => end(reason));
      const fallback = setInterval(async () => {
        const reason = await sessionEndReason(info.sid).catch(() => null);
        if (reason) end(reason);
      }, FALLBACK_CHECK_MS);
      const ping = setInterval(() => send(": ping\n\n"), PING_MS);

      cleanup = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        clearInterval(fallback);
        clearInterval(ping);
        try {
          controller.close();
        } catch {}
      };
      request.signal.addEventListener("abort", () => cleanup());

      send("retry: 3000\n\n");
      // The session may have ended between the access check and the subscription.
      const reason = await sessionEndReason(info.sid);
      if (reason) end(reason);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
