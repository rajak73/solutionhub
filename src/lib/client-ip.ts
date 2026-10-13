import "server-only";
import { headers } from "next/headers";
import { config } from "./config";

/**
 * NFR-02: the client IP comes only from the trusted edge header (TRUSTED_IP_HEADER),
 * which the CDN / load balancer overwrites. Without it (local dev, app exposed directly),
 * Next.js fills x-forwarded-for from the socket; a client-supplied value would be trusted,
 * so production must set TRUSTED_IP_HEADER.
 */
export function ipFromHeaders(h: Headers): string {
  const name = config.trustedIpHeader || "x-forwarded-for";
  const raw = h.get(name) ?? "";
  const first = raw.split(",")[0]?.trim() ?? "";
  return normalizeIp(first) || "0.0.0.0";
}

export async function getClientIp(): Promise<string> {
  return ipFromHeaders(await headers());
}

export function normalizeIp(ip: string): string {
  return ip.replace(/^::ffff:/i, "").trim(); // IPv4-mapped IPv6 → IPv4
}
