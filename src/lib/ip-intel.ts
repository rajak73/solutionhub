import "server-only";
import { BlockList, isIP } from "node:net";
import { db } from "./db";

export type IpVerdict = { verdict: "ALLOW" | "BLOCK"; reason: string; geo: string };

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // FR-06
const TOR_REFRESH_MS = 60 * 60 * 1000; // BRD 8.5: refreshed hourly
const PROVIDER_TIMEOUT_MS = 3000;

const PROVIDER = (process.env.IP_PROVIDER || "ip-api").toLowerCase(); // "ipqs" | "ip-api" | "none"
const FAIL_CLOSED = process.env.IP_FAIL_CLOSED !== "false"; // FR-06, configurable
const ALLOW_PRIVATE = process.env.ALLOW_PRIVATE_IPS !== "false";
const FRAUD_THRESHOLD = Number(process.env.IPQS_FRAUD_THRESHOLD || 75);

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

function buildList(cidrs: string[]) {
  const list = new BlockList();
  for (const c of cidrs) {
    const p = parseCidr(c);
    if (p) list.addSubnet(p.address, p.prefix, p.family);
  }
  return list;
}

function inList(list: BlockList, ip: string) {
  const v = isIP(ip);
  return v ? list.check(ip, v === 4 ? "ipv4" : "ipv6") : false;
}

const PRIVATE = buildList([
  "127.0.0.0/8",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
  "100.64.0.0/10", // carrier-grade NAT; real CGNAT users arrive with a public IP at the edge
  "::1/128",
  "fc00::/7",
  "fe80::/10",
]);

// ---------- Tor exit list ----------

const torState = globalThis as unknown as { torExits?: Set<string>; torFetchedAt?: number; torLoading?: Promise<void> };

async function refreshTorList() {
  try {
    const res = await fetch("https://check.torproject.org/torbulkexitlist", {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(String(res.status));
    const ips = (await res.text()).split("\n").map((l) => l.trim()).filter((l) => isIP(l));
    torState.torExits = new Set(ips);
    torState.torFetchedAt = Date.now();
  } catch (err) {
    // Keep the previous list; try again on a later request.
    console.warn("[ip] Tor exit list refresh failed:", (err as Error).message);
    torState.torFetchedAt = Date.now() - TOR_REFRESH_MS + 5 * 60 * 1000;
  }
}

async function isTorExit(ip: string) {
  if (!torState.torFetchedAt || Date.now() - torState.torFetchedAt > TOR_REFRESH_MS) {
    torState.torLoading ??= refreshTorList().finally(() => (torState.torLoading = undefined));
    // First load: wait for it. Later refreshes: use the old list meanwhile.
    if (!torState.torExits) await torState.torLoading;
  }
  return torState.torExits?.has(ip) ?? false;
}

// ---------- providers ----------

type ProviderResult = { anonymizing: boolean; reason: string; geo: string };

async function queryIpApi(ip: string): Promise<ProviderResult> {
  // Free tier (non-commercial, 45 req/min). Use IPQS or another paid provider in production.
  const res = await fetch(
    `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,message,countryCode,city,isp,proxy,hosting`,
    { signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) },
  );
  const data = (await res.json()) as {
    status: string;
    message?: string;
    countryCode?: string;
    city?: string;
    proxy?: boolean;
    hosting?: boolean;
  };
  if (data.status !== "success") throw new Error(`ip-api: ${data.message ?? "failed"}`);
  const geo = [data.city, data.countryCode].filter(Boolean).join(", ");
  if (data.proxy) return { anonymizing: true, reason: "proxy/vpn/tor", geo };
  if (data.hosting) return { anonymizing: true, reason: "hosting/datacenter", geo };
  return { anonymizing: false, reason: "clean", geo };
}

async function queryIpqs(ip: string): Promise<ProviderResult> {
  const key = process.env.IPQS_API_KEY;
  if (!key) throw new Error("IPQS_API_KEY is not set");
  const res = await fetch(
    `https://ipqualityscore.com/api/json/ip/${key}/${encodeURIComponent(ip)}?strictness=1&allow_public_access_points=true`,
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
    ISP?: string;
    host?: string;
    connection_type?: string;
  };
  if (!d.success) throw new Error(`ipqs: ${d.message ?? "failed"}`);
  const geo = [d.city, d.country_code].filter(Boolean).join(", ");
  if (d.tor || d.active_tor) return { anonymizing: true, reason: "tor", geo };
  if (d.vpn || d.active_vpn) return { anonymizing: true, reason: "vpn", geo };
  if (d.proxy) return { anonymizing: true, reason: "proxy", geo };
  if (d.connection_type === "Data Center") return { anonymizing: true, reason: "hosting/datacenter", geo };
  if ((d.fraud_score ?? 0) >= FRAUD_THRESHOLD) return { anonymizing: true, reason: `fraud score ${d.fraud_score}`, geo };
  return { anonymizing: false, reason: "clean", geo };
}

// ---------- main check ----------

/** FR-01/02/05/06: decide whether an auth request from this IP may proceed. */
export async function checkIp(ip: string): Promise<IpVerdict> {
  if (!isIP(ip)) return { verdict: FAIL_CLOSED ? "BLOCK" : "ALLOW", reason: "unknown address", geo: "" };

  // 1. Admin allow list beats everything (FR-05), then the admin block list.
  const rules = db.prepare("SELECT cidr, type FROM ip_rules").all() as { cidr: string; type: "BLOCK" | "ALLOW" }[];
  if (inList(buildList(rules.filter((r) => r.type === "ALLOW").map((r) => r.cidr)), ip)) {
    return { verdict: "ALLOW", reason: "allow list", geo: "" };
  }
  if (inList(buildList(rules.filter((r) => r.type === "BLOCK").map((r) => r.cidr)), ip)) {
    return { verdict: "BLOCK", reason: "block list", geo: "" };
  }

  // Local / LAN addresses can't be looked up; allowed unless ALLOW_PRIVATE_IPS=false.
  if (inList(PRIVATE, ip)) {
    return { verdict: ALLOW_PRIVATE ? "ALLOW" : "BLOCK", reason: "private network", geo: "Local network" };
  }

  // 2. Tor exit nodes.
  if (await isTorExit(ip)) return { verdict: "BLOCK", reason: "tor", geo: "" };

  // 3. Provider verdict, cached 24 h.
  const cached = db.prepare("SELECT verdict, reason, geo, checked_at FROM ip_cache WHERE ip = ?").get(ip) as
    | (IpVerdict & { checked_at: number })
    | undefined;
  if (cached && Date.now() - cached.checked_at < CACHE_TTL_MS) {
    return { verdict: cached.verdict, reason: cached.reason, geo: cached.geo };
  }
  if (PROVIDER === "none") return { verdict: "ALLOW", reason: "no provider configured", geo: "" };

  try {
    const r = PROVIDER === "ipqs" ? await queryIpqs(ip) : await queryIpApi(ip);
    const result: IpVerdict = { verdict: r.anonymizing ? "BLOCK" : "ALLOW", reason: r.reason, geo: r.geo };
    db.prepare(
      `INSERT INTO ip_cache (ip, verdict, reason, geo, checked_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(ip) DO UPDATE SET verdict = excluded.verdict, reason = excluded.reason,
         geo = excluded.geo, checked_at = excluded.checked_at`,
    ).run(ip, result.verdict, result.reason, result.geo, Date.now());
    return result;
  } catch (err) {
    console.warn("[ip] provider lookup failed:", (err as Error).message);
    // FR-06: provider down → fail closed for unknown IPs (configurable). Not cached.
    return { verdict: FAIL_CLOSED ? "BLOCK" : "ALLOW", reason: "provider unavailable", geo: "" };
  }
}

/** Approximate location for evidence, without blocking anything. */
export function cachedGeo(ip: string): string {
  if (inList(PRIVATE, ip)) return "Local network";
  const row = db.prepare("SELECT geo FROM ip_cache WHERE ip = ?").get(ip) as { geo: string } | undefined;
  return row?.geo || "Unknown";
}
