import { describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { checkIp } from "@/lib/ip-intel";
import { issueOtp, verifyOtp } from "@/lib/otp";
import { clearLoginFailures, hit, loginGate, recordLoginFailure } from "@/lib/rate-limit";
import { redis } from "@/lib/redis";

describe("IP verdicts (FR-01..06, §8.5) with the mock provider", () => {
  it("private addresses are allowed (dev)", async () => {
    expect(await checkIp("127.0.0.1")).toMatchObject({ verdict: "ALLOW", reason: "private network" });
  });
  it("provider-flagged IPs are blocked and the verdict is cached 24 h", async () => {
    expect(await checkIp("203.0.113.50")).toMatchObject({ verdict: "BLOCK" });
    expect(await redis.pttl("ipv:203.0.113.50")).toBeGreaterThan(23 * 3600_000);
    expect(await checkIp("8.8.4.4")).toMatchObject({ verdict: "ALLOW" });
  });
  it("admin allow list overrides the provider (FR-05); block list refuses", async () => {
    await pool.query("INSERT INTO ip_rules (cidr, type) VALUES ('203.0.113.0/28', 'ALLOW'), ('9.9.9.0/24', 'BLOCK')");
    expect(await checkIp("203.0.113.5")).toMatchObject({ verdict: "ALLOW", reason: "allow list" });
    expect(await checkIp("9.9.9.9")).toMatchObject({ verdict: "BLOCK", reason: "block list" });
    await pool.query("DELETE FROM ip_rules");
  });
  it("garbage addresses fail closed", async () => {
    expect(await checkIp("not-an-ip")).toMatchObject({ verdict: "BLOCK" });
  });
});

describe("OTP (FR-62)", () => {
  it("correct code works once", async () => {
    const code = await issueOtp("otp1@example.com", "EMAIL", "ACCESS_REQUEST");
    expect(await verifyOtp("otp1@example.com", "ACCESS_REQUEST", code)).toBe("OK");
    expect(await verifyOtp("otp1@example.com", "ACCESS_REQUEST", code)).toBe("MISSING");
  });
  it("5 wrong attempts burn the code", async () => {
    const code = await issueOtp("otp2@example.com", "EMAIL", "ACCESS_REQUEST");
    for (let i = 0; i < 4; i++) expect(await verifyOtp("otp2@example.com", "ACCESS_REQUEST", "000000")).toBe("INVALID");
    expect(await verifyOtp("otp2@example.com", "ACCESS_REQUEST", "000001")).toBe("TOO_MANY_ATTEMPTS");
    expect(await verifyOtp("otp2@example.com", "ACCESS_REQUEST", code)).toBe("TOO_MANY_ATTEMPTS");
  });
  it("expires after 10 minutes; a new code replaces the old one", async () => {
    const old = await issueOtp("otp3@example.com", "EMAIL", "ACCESS_REQUEST");
    await pool.query("UPDATE otp_codes SET expires_at = now() - interval '1 second' WHERE target = 'otp3@example.com'");
    expect(await verifyOtp("otp3@example.com", "ACCESS_REQUEST", old)).toBe("EXPIRED");
    const fresh = await issueOtp("otp3@example.com", "EMAIL", "ACCESS_REQUEST");
    expect(await verifyOtp("otp3@example.com", "ACCESS_REQUEST", old)).toBe("INVALID");
    expect(await verifyOtp("otp3@example.com", "ACCESS_REQUEST", fresh)).toBe("OK");
  });
  it("stores only the hash", async () => {
    const code = await issueOtp("otp4@example.com", "EMAIL", "ACCESS_REQUEST");
    const { rows } = await pool.query("SELECT code_hash FROM otp_codes WHERE target = 'otp4@example.com'");
    expect(rows[0].code_hash).not.toContain(code);
  });
});

describe("rate limits (FR-50)", () => {
  it("per IP: 20 failures → CAPTCHA, 40 → blocked", async () => {
    const ip = "10.50.0.1";
    for (let i = 0; i < 19; i++) await recordLoginFailure(ip, null);
    expect(await loginGate(ip, null)).toEqual({ state: "ok" });
    await recordLoginFailure(ip, null);
    expect(await loginGate(ip, null)).toEqual({ state: "captcha" });
    for (let i = 0; i < 20; i++) await recordLoginFailure(ip, null);
    expect(await loginGate(ip, null)).toMatchObject({ state: "blocked", minutes: 15 });
  });
  it("per account: 5 → CAPTCHA, cleared on success", async () => {
    for (let i = 0; i < 5; i++) await recordLoginFailure(`10.51.0.${i}`, 999_001);
    expect(await loginGate("10.51.1.1", 999_001)).toEqual({ state: "captcha" });
    await clearLoginFailures(999_001);
    expect(await loginGate("10.51.1.1", 999_001)).toEqual({ state: "ok" });
  });
  it("fixed window counter", async () => {
    expect(await hit("t:x", 60_000)).toBe(1);
    expect(await hit("t:x", 60_000)).toBe(2);
  });
});
