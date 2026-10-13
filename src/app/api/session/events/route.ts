import { cookies } from "next/headers";
import { getClientIp } from "@/lib/client-ip";
import { db } from "@/lib/db";
import { sha256 } from "@/lib/device";
import { checkIp } from "@/lib/ip-intel";
import { SESSION_COOKIE, markSessionIpChecked, revokeSessionForIp, sessionEndReason } from "@/lib/session";

const POLL_MS = 2000; // FR-23 / NFR-06: revocations reach the browser within 5 s
const PING_MS = 20000; // keeps proxies from closing an idle stream
const IP_RECHECK_MS = 15 * 60 * 1000; // FR-04

/**
 * Server-Sent Events channel for one session. Sends `ended` with the reason as soon
 * as the session is revoked (lock, device reset, network, replaced) and then closes.
 */
export async function GET(request: Request) {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return new Response("Unauthorized", { status: 401 });
  const hash = sha256(token);
  const ip = await getClientIp();

  const row = db.prepare("SELECT user_id, ip, ip_checked_at FROM sessions WHERE id = ?").get(hash) as
    | { user_id: number; ip: string; ip_checked_at: number }
    | undefined;
  if (!row) return new Response("Unauthorized", { status: 401 });

  const encoder = new TextEncoder();
  let poll: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      let lastPing = Date.now();
      // A new connection from a different IP is checked right away; otherwise every 15 min.
      let lastIpCheck = row.ip === ip ? row.ip_checked_at : 0;

      const close = () => {
        if (closed) return;
        closed = true;
        clearInterval(poll);
        try {
          controller.close();
        } catch {}
      };

      const tick = async () => {
        if (closed) return;
        if (!sessionEndReason(hash) && Date.now() - lastIpCheck > IP_RECHECK_MS) {
          lastIpCheck = Date.now();
          const verdict = await checkIp(ip);
          if (verdict.verdict === "BLOCK") revokeSessionForIp(hash, row.user_id, ip, verdict.reason);
          else markSessionIpChecked(hash, ip);
        }
        const reason = sessionEndReason(hash);
        if (reason) {
          controller.enqueue(encoder.encode(`event: ended\ndata: ${reason}\n\n`));
          close();
          return;
        }
        if (Date.now() - lastPing > PING_MS) {
          lastPing = Date.now();
          controller.enqueue(encoder.encode(": ping\n\n"));
        }
      };

      controller.enqueue(encoder.encode("retry: 3000\n\n"));
      await tick();
      poll = setInterval(tick, POLL_MS);
      request.signal.addEventListener("abort", close);
    },
    cancel() {
      closed = true;
      clearInterval(poll);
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
