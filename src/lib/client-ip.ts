import "server-only";
import { headers } from "next/headers";

/**
 * NFR-02: read the client IP only from the trusted edge header.
 *
 * In production set TRUSTED_IP_HEADER to the header your CDN / load balancer
 * overwrites (e.g. "cf-connecting-ip" on Cloudflare, "x-real-ip" behind nginx).
 * Without it we fall back to x-forwarded-for, which Next.js fills from the socket
 * when absent but which a client can spoof when the app is exposed directly.
 */
const TRUSTED_HEADER = (process.env.TRUSTED_IP_HEADER || "x-forwarded-for").toLowerCase();

export async function getClientIp(): Promise<string> {
  const raw = (await headers()).get(TRUSTED_HEADER) ?? "";
  // x-forwarded-for may be a list; the first entry is the original client.
  const first = raw.split(",")[0]?.trim() ?? "";
  return normalizeIp(first) || "0.0.0.0";
}

export function normalizeIp(ip: string): string {
  // "::ffff:1.2.3.4" (IPv4-mapped IPv6) -> "1.2.3.4"
  return ip.replace(/^::ffff:/i, "").trim();
}
