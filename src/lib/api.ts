import "server-only";
import { unstable_rethrow } from "next/navigation";
import { NextResponse, connection } from "next/server";
import type { DeviceContext } from "./device-binding";
import { ServiceError } from "./errors";
import { presentedDeviceToken } from "./device";
import { requireAdmin } from "./admin";
import { getCurrentSession } from "./session";
import { audit } from "./audit";
import { ipFromHeaders } from "./client-ip";
import { checkIp } from "./ip-intel";
import { COOKIE, cookieOptions, type CookieSpec } from "./session";

export type ApiError = { error: string; code: string; [k: string]: unknown };

export function json(body: unknown, status = 200, opts: { cookies?: CookieSpec[]; clear?: string[] } = {}) {
  const res = NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
  for (const c of opts.cookies ?? []) res.cookies.set(c.name, c.value, cookieOptions(c));
  for (const name of opts.clear ?? []) res.cookies.delete(name);
  return res;
}

export function fail(status: number, code: string, error: string, extra: Record<string, unknown> = {}) {
  return json({ error, code, ...extra } satisfies ApiError, status);
}

export async function readBody(req: Request): Promise<Record<string, unknown>> {
  const type = req.headers.get("content-type") ?? "";
  try {
    if (type.includes("application/json")) return ((await req.json()) ?? {}) as Record<string, unknown>;
    if (type.includes("form")) return Object.fromEntries((await req.formData()).entries());
  } catch {}
  return {};
}

export function str(body: Record<string, unknown>, key: string, max = 500) {
  const v = body[key];
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

/**
 * NFR-04 CSRF: every state-changing request must come from this site. Browsers always send
 * Origin on POST/DELETE; a missing or foreign Origin is refused.
 */
export function checkOrigin(req: Request): NextResponse | null {
  const origin = req.headers.get("origin");
  // Behind more than one proxy X-Forwarded-Host can be a list; the first entry is the host the browser used.
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host"))?.split(",")[0]?.trim();
  try {
    if (origin && host && new URL(origin).host === host) return null;
  } catch {}
  return fail(403, "CSRF", "Request origin not allowed.");
}

// Shown for every network refusal (FR-02, NFR-10): what happened, not how we detected it.
export const NETWORK_BLOCKED = "Login is not allowed from this network. Turn off any VPN or proxy and try again.";

/** FR-01/02/03: runs before any credentials are read. Returns the IP, or a 403 response. */
export async function networkGate(req: Request, endpoint: string): Promise<{ ip: string; blocked: NextResponse | null }> {
  const ip = ipFromHeaders(req.headers);
  const verdict = await checkIp(ip);
  if (verdict.verdict === "BLOCK") {
    await audit("IP_BLOCKED", { ip, details: { reason: verdict.reason, endpoint } });
    return { ip, blocked: fail(403, "IP_BLOCKED", NETWORK_BLOCKED) };
  }
  return { ip, blocked: null };
}

/** Standard preamble for public POST endpoints: CSRF, then the network check. */
export async function guardPost(req: Request, endpoint: string) {
  const csrf = checkOrigin(req);
  if (csrf) return { ip: "", blocked: csrf };
  return networkGate(req, endpoint);
}

export function cookieValue(req: Request, name: string): string | undefined {
  const header = req.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

export { COOKIE };

// ---------- route wrapper ----------


type Handler<C> = (req: Request, ctx: C) => Promise<Response>;

/** Turns ServiceErrors into JSON error responses; anything else is a 500 without details. */
export function route<C = unknown>(fn: Handler<C>): Handler<C> {
  return async (req, ctx) => {
    try {
      await connection(); // per-user, per-request: never prerendered
      return await fn(req, ctx);
    } catch (err) {
      unstable_rethrow(err); // let Next.js handle its own control-flow errors
      if (err instanceof ServiceError) {
        return fail(err.status, err.code, err.message, Object.keys(err.fields).length ? { fields: err.fields } : {});
      }
      console.error("[api]", err);
      return fail(500, "INTERNAL", "Something went wrong. Please try again.");
    }
  };
}

/** Device signals for §8.3: cookie (or IndexedDB copy from the body), fingerprint, UA, IP. */
export function deviceContext(req: Request, body: Record<string, unknown>, ip: string): DeviceContext {
  return {
    ip,
    userAgent: req.headers.get("user-agent") ?? "",
    presentedToken: presentedDeviceToken(cookieValue(req, COOKIE.device), body.deviceToken),
    fingerprint: body.fingerprint,
  };
}

// ---------- admin routes ----------


/** Admin API preamble: CSRF for writes, then role + 2FA + action rate limit (NFR-03). */
export async function adminRequest(req: Request) {
  if (req.method !== "GET") {
    const csrf = checkOrigin(req);
    if (csrf) throw new ServiceError(403, "CSRF", "Request origin not allowed.");
  }
  const admin = await requireAdmin({ isAction: req.method !== "GET" });
  return { admin, ip: ipFromHeaders(req.headers) };
}

export async function idParam(ctx: { params: Promise<{ id: string }> }) {
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id) || id <= 0) throw new ServiceError(400, "BAD_ID", "Invalid id.");
  return id;
}

// ---------- expert (task workspace) routes ----------


/** FR-91: task routes need a valid session on the bound device; writes need a same-site Origin. */
export async function expertRequest(req: Request) {
  if (req.method !== "GET") {
    const csrf = checkOrigin(req);
    if (csrf) throw new ServiceError(403, "CSRF", "Request origin not allowed.");
  }
  const session = await getCurrentSession();
  if (!session) throw new ServiceError(401, "UNAUTHENTICATED", "Log in first.");
  return { session, ip: ipFromHeaders(req.headers) };
}

export async function taskIdParam(ctx: { params: Promise<{ id: string }> }) {
  return (await ctx.params).id;
}
