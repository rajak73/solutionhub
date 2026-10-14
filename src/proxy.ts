import { NextResponse, type NextRequest } from "next/server";
import { ipFromHeaders } from "@/lib/client-ip";
import { one } from "@/lib/db";
import {
  COOKIE,
  NOTICE_REASONS,
  cookieOptions,
  readAccess,
  recheckSessionIp,
  refreshSession,
  sessionCookies,
  type EndReason,
} from "@/lib/session";

/**
 * Runs before every page and API request (Node.js runtime):
 * - access token valid → re-check the IP at most every 15 min (FR-04)
 * - access token missing/expired + refresh token → rotate (FR-41/42, FR-03 network check)
 * - session ended by the system → clear cookies and leave a notice cookie (NFR-10)
 * New cookies go on the response *and* on the forwarded request, so the page rendered
 * for this same request already sees the fresh access token.
 */
export async function proxy(request: NextRequest) {
  const access = request.cookies.get(COOKIE.access)?.value;
  const refresh = request.cookies.get(COOKIE.refresh)?.value;
  if (!access && !refresh) return NextResponse.next();

  const ip = ipFromHeaders(request.headers);
  const set: { name: string; value: string; options: ReturnType<typeof cookieOptions> }[] = [];
  const clear: string[] = [];
  let ended: EndReason | null = null;

  let info = await readAccess(access);
  if (!info && refresh) {
    const r = await refreshSession(refresh, ip);
    if (r.ok) {
      info = r.info;
      for (const c of sessionCookies(r.tokens)) set.push({ name: c.name, value: c.value, options: cookieOptions(c) });
    } else {
      clear.push(COOKIE.access, COOKIE.refresh);
      ended = r.reason;
    }
  } else if (!info) {
    clear.push(COOKIE.access);
  }

  if (info && !(await recheckSessionIp(info, ip))) {
    clear.push(COOKIE.access, COOKIE.refresh);
    ended = "IP";
  }

  // AC-28: someone else's task page is a real 404. The page itself streams (PPR), so by the time
  // it could call notFound() the 200 status is already sent; decide here, before rendering.
  const taskPage = /^\/tasks\/([^/]+)\/?$/.exec(request.nextUrl.pathname);
  const missingTask = !!(taskPage && info && !ended && !(await ownsTask(info.uid, taskPage[1])));

  // Forward the updated cookies to the app for this request.
  for (const name of clear) request.cookies.delete(name);
  for (const c of set) request.cookies.set(c.name, c.value);
  const notice = ended && NOTICE_REASONS.includes(ended) ? ended : null;
  if (notice) request.cookies.set(COOKIE.ended, notice);

  const response = missingTask
    ? NextResponse.rewrite(new URL("/_task-not-found", request.url), { request: { headers: new Headers(request.headers) } })
    : NextResponse.next({ request: { headers: new Headers(request.headers) } });
  for (const name of clear) response.cookies.delete(name);
  for (const c of set) response.cookies.set(c.name, c.value, c.options);
  if (notice) {
    response.cookies.set(COOKIE.ended, notice, { path: "/", sameSite: "lax", maxAge: 24 * 60 * 60, httpOnly: false });
  }
  return response;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function ownsTask(uid: number, id: string) {
  if (!UUID_RE.test(id)) return false;
  return !!(await one("SELECT 1 FROM tasks WHERE id = $1 AND user_id = $2", [id, uid]));
}

export const config = {
  matcher: [
    // Everything except static assets and the endpoints that manage tokens themselves.
    "/((?!_next/static|_next/image|favicon.ico|api/auth/refresh|api/auth/login|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt)$).*)",
  ],
};
