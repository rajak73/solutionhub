import { NextResponse } from "next/server";
import { COOKIE, checkOrigin, cookieValue, json, route } from "@/lib/api";
import { audit } from "@/lib/audit";
import { ipFromHeaders } from "@/lib/client-ip";
import { one } from "@/lib/db";
import { readAccess, revokeSession } from "@/lib/session";
import { sha256 } from "@/lib/tokens";

/** POST /auth/logout: ends the current session. HTML forms get a redirect, API clients JSON. */
export const POST = route(async (req) => {
  const csrf = checkOrigin(req);
  if (csrf) return csrf;

  const info = await readAccess(cookieValue(req, COOKIE.access));
  const refresh = cookieValue(req, COOKIE.refresh);
  const sid =
    info?.sid ??
    (refresh
      ? (await one<{ id: string }>("SELECT id FROM sessions WHERE refresh_token_hash = $1", [sha256(refresh)]))?.id
      : undefined);
  if (sid) {
    await revokeSession(sid, "LOGOUT");
    await audit("LOGOUT", { userId: info?.uid, ip: ipFromHeaders(req.headers) });
  }

  const wantsHtml = (req.headers.get("accept") ?? "").includes("text/html");
  const res = wantsHtml ? NextResponse.redirect(new URL("/", req.url), 303) : json({ ok: true });
  for (const name of [COOKIE.access, COOKIE.refresh, COOKIE.ended]) res.cookies.delete(name);
  return res;
});
