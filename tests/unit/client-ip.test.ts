import { describe, expect, it } from "vitest";
import { normalizeIp, parseTrustedProxies, resolveClientIp } from "../../server/client-ip.mjs";

const spoofed = {
  "x-forwarded-for": "8.8.8.8",
  "x-real-ip": "8.8.4.4",
  "cf-connecting-ip": "1.1.1.1",
  "true-client-ip": "9.9.9.9",
  forwarded: "for=7.7.7.7",
};

describe("client IP resolution (NFR-02)", () => {
  it("no TRUSTED_IP_HEADER: socket address only; every forwarded header is ignored", () => {
    expect(resolveClientIp({ remoteAddress: "::ffff:203.0.113.9", headers: spoofed, trustedHeader: "", trustedProxies: null })).toBe("203.0.113.9");
    expect(resolveClientIp({ remoteAddress: "::1", headers: spoofed, trustedHeader: "", trustedProxies: null })).toBe("::1");
  });

  it("trusted header: only that header, only the entry the proxy wrote (the last one)", () => {
    const headers = { ...spoofed, "cf-connecting-ip": "198.51.100.7" };
    expect(resolveClientIp({ remoteAddress: "10.0.0.2", headers, trustedHeader: "cf-connecting-ip", trustedProxies: null })).toBe("198.51.100.7");
    // client prepends a fake hop; the proxy appends the real one
    const xff = { "x-forwarded-for": "10.0.0.99, 203.0.113.50" };
    expect(resolveClientIp({ remoteAddress: "10.0.0.2", headers: xff, trustedHeader: "x-forwarded-for", trustedProxies: null })).toBe("203.0.113.50");
  });

  it("trusted header missing or garbage → 0.0.0.0 (refused by the network check)", () => {
    expect(resolveClientIp({ remoteAddress: "10.0.0.2", headers: spoofed, trustedHeader: "x-test-client-ip", trustedProxies: null })).toBe("0.0.0.0");
    expect(resolveClientIp({ remoteAddress: "10.0.0.2", headers: { "x-test-client-ip": "not-an-ip" }, trustedHeader: "x-test-client-ip", trustedProxies: null })).toBe("0.0.0.0");
  });

  it("TRUSTED_PROXY_CIDRS: the header is only honoured from a trusted proxy", () => {
    const proxies = parseTrustedProxies("10.0.0.0/8, 192.0.2.10");
    const headers = { "x-real-ip": "198.51.100.7" };
    expect(resolveClientIp({ remoteAddress: "10.1.2.3", headers, trustedHeader: "x-real-ip", trustedProxies: proxies })).toBe("198.51.100.7");
    expect(resolveClientIp({ remoteAddress: "203.0.113.5", headers, trustedHeader: "x-real-ip", trustedProxies: proxies })).toBe("203.0.113.5");
    expect(() => parseTrustedProxies("nope")).toThrow(/TRUSTED_PROXY_CIDRS/);
  });

  it("normalises ports, brackets and IPv4-mapped addresses", () => {
    expect(normalizeIp("1.2.3.4:5678")).toBe("1.2.3.4");
    expect(normalizeIp("[2001:db8::1]:443")).toBe("2001:db8::1");
    expect(normalizeIp("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(normalizeIp("evil")).toBe("");
  });
});
