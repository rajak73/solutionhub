// NFR-02: decide the client IP once, at the edge of the app, and never from anything a client
// can set. Used by server.mjs (runtime) and the unit tests.
import { BlockList, isIP } from "node:net";

/** Internal header carrying the resolved IP into the app. server.mjs always overwrites it. */
export const CLIENT_IP_HEADER = "x-sdal-client-ip";

/** Headers that can carry a client IP. Any a client sends are dropped unless it's the configured trusted one. */
export const FORWARDING_HEADERS = [
  "x-forwarded-for",
  "x-real-ip",
  "cf-connecting-ip",
  "true-client-ip",
  "x-client-ip",
  "x-cluster-client-ip",
  "fastly-client-ip",
  "forwarded",
  CLIENT_IP_HEADER,
];

/** "::ffff:1.2.3.4" → "1.2.3.4", "1.2.3.4:5678" → "1.2.3.4", "[2001:db8::1]:443" → "2001:db8::1". */
export function normalizeIp(raw) {
  let ip = String(raw ?? "").trim();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(ip);
  if (bracketed) ip = bracketed[1];
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(ip)) ip = ip.slice(0, ip.lastIndexOf(":"));
  ip = ip.replace(/^::ffff:/i, "");
  return isIP(ip) ? ip : "";
}

/** "10.0.0.0/8, 192.0.2.1" → BlockList, or null when empty. */
export function parseTrustedProxies(list) {
  const items = String(list ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!items.length) return null;
  const bl = new BlockList();
  for (const item of items) {
    const [addr, prefix] = item.split("/");
    const v = isIP(addr);
    if (!v) throw new Error(`TRUSTED_PROXY_CIDRS: "${item}" is not an IP or CIDR range`);
    const family = v === 4 ? "ipv4" : "ipv6";
    bl.addSubnet(addr, prefix === undefined ? (v === 4 ? 32 : 128) : Number(prefix), family);
  }
  return bl;
}

/**
 * - No trusted header configured: the TCP peer address, full stop. Every forwarded header is ignored.
 * - Trusted header configured: only that header, and only the entry the trusted proxy wrote:
 *   the last one in a comma list (proxies append; anything before it came from the client).
 * - TRUSTED_PROXY_CIDRS set: the header is only honoured when the request really comes from
 *   one of those proxies; otherwise the peer address is used.
 * Anything unusable resolves to "0.0.0.0", which the network check refuses (fail closed).
 */
export function resolveClientIp({ remoteAddress, headers, trustedHeader, trustedProxies }) {
  const peer = normalizeIp(remoteAddress);
  if (!trustedHeader) return peer || "0.0.0.0";
  if (trustedProxies) {
    const family = isIP(peer) === 6 ? "ipv6" : "ipv4";
    if (!peer || !trustedProxies.check(peer, family)) return peer || "0.0.0.0";
  }
  const raw = headers[trustedHeader];
  const value = Array.isArray(raw) ? raw[raw.length - 1] : raw;
  const last = String(value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .pop();
  return normalizeIp(last) || "0.0.0.0";
}
