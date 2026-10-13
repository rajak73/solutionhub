import "server-only";
import { BlockList, isIP } from "node:net";
import { config } from "./config";
import { query } from "./db";
import { redis } from "./redis";

export type IpVerdict = { verdict: "ALLOW" | "BLOCK"; reason: string; geo: string };

const PROVIDER_TIMEOUT_MS = 3000;
const TOR_REFRESH_MS = 60 * 60 * 1000; // §8.5: hourly

// ---------- CIDR helpers ----------

export function parseCidr(input: string): { address: string; prefix: number; family: "ipv4" | "ipv6" } | null {
  const [address, prefixRaw] = input.trim().split("/");
  const version = isIP(address ?? "");
  if (!version) return null;
  const max = version === 4 ? 32 : 128;
  const prefix = prefixRaw === undefined ? max : Number(prefixRaw);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) return null;
  return { address, prefix, family: version === 4 ? "ipv4" : "ipv6" };
}

export function buildList(cidrs: string[]) {
  const list = new BlockList();
  for (const c of cidrs) {
    const p = parseCidr(c);
    if (p) list.addSubnet(p.address, p.prefix, p.family);
  }
  return list;
}

export function inList(list: BlockList, ip: string) {
  const v = isIP(ip);
  return v ? list.check(ip, v === 4 ? "ipv4" : "ipv6") : false;
}

const PRIVATE = buildList([
  "127.0.0.0/8",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
  "100.64.0.0/10",
  "::1/128",
  "fc00::/7",
  "fe80::/10",
]);

export function isPrivateIp(ip: string) {
  return inList(PRIVATE, ip);
}

// ---------- providers (adapter interface) ----------

export type ProviderResult = { anonymizing: boolean; reason: string; geo: string };
export type IpProvider = { name: string; lookup(ip: string): Promise<ProviderResult> };

const ipApi: IpProvider = {
  name: "ip-api",
  async lookup(ip) {
    const res = await fetch(
      `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,message,countryCode,city,proxy,hosting`,
      { signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) },
    );
    const d = (await res.json()) as {
      status: string;
      message?: string;
      countryCode?: string;
      city?: string;
      proxy?: boolean;
      hosting?: boolean;
    };
    if (d.status !== "success") throw new Error(`ip-api: ${d.message ?? "failed"}`);
    const geo = [d.city, d.countryCode].filter(Boolean).join(", ");
    if (d.proxy) return { anonymizing: true, reason: "proxy/vpn/tor", geo };
    if (d.hosting) return { anonymizing: true, reason: "hosting/datacenter", geo };
    return { anonymizing: false, reason: "clean", geo };
  },
};

const ipqs: IpProvider = {
  name: "ipqs",
  async lookup(ip) {
    if (!config.ip.ipqsKey) throw new Error("IPQS_API_KEY is not set");
    const res = await fetch(
      `https://ipqualityscore.com/api/json/ip/${config.ip.ipqsKey}/${encodeURIComponent(ip)}?strictness=1&allow_public_access_points=true`,
      { signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) },
    );
    const d = (await res.json()) as {
      success: boolean;
      message?: string;
      proxy?: boolean;
      vpn?: boolean;
      tor?: boolean;
      active_vpn?: boolean;
      active_tor?: boolean;
      fraud_score?: number;
      country_code?: string;
      city?: string;
      connection_type?: string;
    };
    if (!d.success) throw new Error(`ipqs: ${d.message ?? "failed"}`);
    const geo = [d.city, d.country_code].filter(Boolean).join(", ");
    if (d.tor || d.active_tor) return { anonymizing: true, reason: "tor", geo };
    if (d.vpn || d.active_vpn) return { anonymizing: true, reason: "vpn", geo };
    if (d.proxy) return { anonymizing: true, reason: "proxy", geo };
    if (d.connection_type === "Data Center") return { anonymizing: true, reason: "hosting/datacenter", geo };
    if ((d.fraud_score ?? 0) >= config.ip.fraudThreshold) {
      return { anonymizing: true, reason: `fraud score ${d.fraud_score}`, geo };
    }
    return { anonymizing: false, reason: "clean", geo };
  },
};

// Dev/tests: no network. IPs inside IP_MOCK_ANONYMIZING are flagged as VPN.
const mockFlagged = buildList(config.ip.mockAnonymizing);
const mock: IpProvider = {
  name: "mock",
  async lookup(ip) {
    if (inList(mockFlagged, ip)) return { anonymizing: true, reason: "vpn (mock)", geo: "Mockland, XX" };
    return { anonymizing: false, reason: "clean (mock)", geo: "Mumbai, IN" };
  },
};

const PROVIDERS: Record<string, IpProvider> = { "ip-api": ipApi, ipqs, mock };

// ---------- Tor exit list (shared via Redis) ----------

const g = globalThis as unknown as { torLoading?: Promise<void> };

async function refreshTorList() {
  try {
    const res = await fetch("https://check.torproject.org/torbulkexitlist", { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(String(res.status));
    const ips = (await res.text()).split("\n").map((l) => l.trim()).filter((l) => isIP(l));
    if (ips.length) {
      await redis.multi().del("tor:exits:new").sadd("tor:exits:new", ...ips).rename("tor:exits:new", "tor:exits").exec();
    }
    await redis.set("tor:fetched_at", String(Date.now()));
  } catch (err) {
    console.warn("[ip] Tor exit list refresh failed:", (err as Error).message);
    // Try again in 5 minutes rather than on every request.
    await redis.set("tor:fetched_at", String(Date.now() - TOR_REFRESH_MS + 5 * 60_000));
  }
}

async function isTorExit(ip: string) {
  if (!config.ip.torEnabled) return false;
  const fetchedAt = Number((await redis.get("tor:fetched_at")) ?? 0);
  if (Date.now() - fetchedAt > TOR_REFRESH_MS) {
    g.torLoading ??= refreshTorList().finally(() => (g.torLoading = undefined));
    if (!fetchedAt) await g.torLoading; // first load: wait; later refreshes run in the background
  }
  return (await redis.sismember("tor:exits", ip)) === 1;
}

// ---------- main check (FR-01/02/05/06, §8.5) ----------

export async function checkIp(ip: string): Promise<IpVerdict> {
  if (!isIP(ip)) return { verdict: config.ip.failClosed ? "BLOCK" : "ALLOW", reason: "unknown address", geo: "" };

  // 1. Admin allow list beats everything (FR-05), then the admin block list.
  const rules = await query<{ type: "ALLOW" | "BLOCK" }>(
    "SELECT type FROM ip_rules WHERE cidr >>= $1::inet ORDER BY (type = 'ALLOW') DESC LIMIT 1",
    [ip],
  );
  if (rules[0]?.type === "ALLOW") return { verdict: "ALLOW", reason: "allow list", geo: "" };
  if (rules[0]?.type === "BLOCK") return { verdict: "BLOCK", reason: "block list", geo: "" };

  // Localhost / LAN can't be looked up; allowed unless ALLOW_PRIVATE_IPS=false.
  if (isPrivateIp(ip)) {
    return { verdict: config.ip.allowPrivate ? "ALLOW" : "BLOCK", reason: "private network", geo: "Local network" };
  }

  // 2. Tor exit nodes.
  if (await isTorExit(ip)) return { verdict: "BLOCK", reason: "tor", geo: "" };

  // 3. Provider verdict, cached 24 h.
  const cached = await redis.get(`ipv:${ip}`);
  if (cached) return JSON.parse(cached) as IpVerdict;

  const provider = PROVIDERS[config.ip.provider];
  if (!provider) return { verdict: "ALLOW", reason: "no provider configured", geo: "" };
  const started = Date.now();
  try {
    const r = await provider.lookup(ip);
    const result: IpVerdict = { verdict: r.anonymizing ? "BLOCK" : "ALLOW", reason: r.reason, geo: r.geo };
    await redis
      .multi()
      .set(`ipv:${ip}`, JSON.stringify(result), "PX", config.ip.cacheTtlMs)
      .set(`ipgeo:${ip}`, result.geo, "PX", config.ip.cacheTtlMs)
      .lpush("metrics:ip_latency", String(Date.now() - started))
      .ltrim("metrics:ip_latency", 0, 199)
      .exec();
    return result;
  } catch (err) {
    console.warn("[ip] provider lookup failed:", (err as Error).message);
    await redis.incr(`metrics:ip_errors:${new Date().toISOString().slice(0, 13)}`); // per hour (NFR-12)
    // FR-06: provider down → fail closed for unknown IPs (configurable). Not cached.
    return { verdict: config.ip.failClosed ? "BLOCK" : "ALLOW", reason: "provider unavailable", geo: "" };
  }
}

/** Approximate location for lock evidence, without a new lookup. */
export async function cachedGeo(ip: string) {
  if (isPrivateIp(ip)) return "Local network";
  return (await redis.get(`ipgeo:${ip}`)) || "Unknown";
}
