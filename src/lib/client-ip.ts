import "server-only";
import { headers } from "next/headers";
import { CLIENT_IP_HEADER, normalizeIp } from "../../server/client-ip.mjs";

/**
 * NFR-02: the client IP is resolved once in server.mjs (socket address, or the configured
 * TRUSTED_IP_HEADER as written by the trusted proxy) and handed over in an internal header that
 * server.mjs always overwrites. Client-sent X-Forwarded-For & co. never reach this point.
 *
 * Without server.mjs (e.g. plain `next start`) the header is missing: the IP is unknown and the
 * network check refuses the request (fail closed).
 */
let warned = false;
export function ipFromHeaders(h: Headers): string {
  const ip = normalizeIp(h.get(CLIENT_IP_HEADER));
  if (!ip && !warned) {
    warned = true;
    console.error("[ip] No resolved client IP: start the app with server.mjs (npm run dev / npm start). Refusing auth requests.");
  }
  return ip || "0.0.0.0";
}

export async function getClientIp(): Promise<string> {
  return ipFromHeaders(await headers());
}

export { normalizeIp };
