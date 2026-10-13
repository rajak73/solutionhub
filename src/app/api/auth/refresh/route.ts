import { COOKIE, checkOrigin, cookieValue, fail, json, route } from "@/lib/api";
import { ipFromHeaders } from "@/lib/client-ip";
import { refreshSession, sessionCookies } from "@/lib/session";

/**
 * POST /auth/refresh (FR-41/42): rotates the refresh token. Runs the network check,
 * refuses LOCKED/BANNED accounts and sessions no longer on the bound device.
 * (Page navigations refresh automatically in src/proxy.ts; this is the API form.)
 */
export const POST = route(async (req) => {
  const csrf = checkOrigin(req);
  if (csrf) return csrf;
  const token = cookieValue(req, COOKIE.refresh);
  if (!token) return fail(401, "NO_SESSION", "Not logged in.");

  const r = await refreshSession(token, ipFromHeaders(req.headers));
  if (!r.ok) {
    const res = r.reason === "IP" ? fail(403, "IP_BLOCKED", "Login is not allowed from this network.") : fail(401, "SESSION_ENDED", "Your session has ended.", { reason: r.reason });
    res.cookies.delete(COOKIE.access);
    res.cookies.delete(COOKIE.refresh);
    return res;
  }
  return json({ ok: true }, 200, { cookies: sessionCookies(r.tokens) });
});
