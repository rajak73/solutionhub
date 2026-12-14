import { COOKIE, cookieValue } from "@/lib/api";
import { subscribe } from "@/lib/redis";
import { readAccess, sessionEndReason } from "@/lib/session";
import { channel, liveSnapshot } from "@/lib/tasks/events";
import { getOwnedTask } from "@/lib/tasks/service";

const PING_MS = 20_000;

/**
 * GET /api/tasks/{id}/events (FR-83): Server-Sent Events. On every (re)connect it sends a
 * `snapshot` (status + text streamed so far), then live `delta` / `reset` / `status` events.
 * Reloading the page or a dropped connection just reconnects (AC-25). A lock or force logout
 * sends `force_logout` and closes the stream (FR-91); the job itself keeps running.
 */
export async function GET(request: Request, ctx: RouteContext<"/api/tasks/[id]/events">) {
  const info = await readAccess(cookieValue(request, COOKIE.access));
  if (!info) return new Response("Unauthorized", { status: 401 });
  const id = (await ctx.params).id;
  const task = await getOwnedTask(info.uid, id);
  if (!task) return new Response("Not found", { status: 404 }); // AC-28

  const encoder = new TextEncoder();
  let cleanup = () => {};
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      // Everything to undo on close. Registered as soon as it exists, so a client that disconnects
      // while we are still subscribing (the abort fires before we'd otherwise listen) leaks nothing.
      const disposers: Array<() => void> = [];
      cleanup = () => {
        if (closed) return;
        closed = true;
        for (const dispose of disposers.splice(0)) dispose();
        try {
          controller.close();
        } catch {}
      };
      request.signal.addEventListener("abort", () => cleanup(), { once: true });
      if (request.signal.aborted) return cleanup();

      const send = (event: string, data: unknown) => {
        if (!closed) controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      /** Keeps an unsubscribe function, or runs it at once if the stream closed while we awaited. */
      const keep = (dispose: () => void) => (closed ? dispose() : disposers.push(dispose));

      // Subscribe first, then snapshot: the client dedupes deltas by offset, so nothing is lost.
      keep(
        await subscribe(channel(task.id), (raw) => {
          try {
            const e = JSON.parse(raw) as { type: string };
            send(e.type, e);
          } catch {}
        }),
      );
      keep(
        await subscribe(`revoke:${info.sid}`, (reason) => {
          send("force_logout", { reason });
          cleanup();
        }),
      );
      if (closed) return;
      const ping = setInterval(() => !closed && controller.enqueue(encoder.encode(": ping\n\n")), PING_MS);
      disposers.push(() => clearInterval(ping));

      controller.enqueue(encoder.encode("retry: 2000\n\n"));
      const ended = await sessionEndReason(info.sid);
      if (ended) {
        send("force_logout", { reason: ended });
        return cleanup();
      }
      const fresh = await getOwnedTask(info.uid, id);
      if (closed) return;
      send("snapshot", { status: fresh?.status ?? task.status, live: await liveSnapshot(task.id) });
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
