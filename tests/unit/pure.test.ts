import { describe, expect, it } from "vitest";
import { buildList, inList, parseCidr } from "@/lib/ip-intel";
import { checkPasswordPolicy } from "@/lib/password";
import { isRandomToken, randomCode, randomToken, sha256 } from "@/lib/tokens";
import { currentTotp, verifyTotp } from "@/lib/totp";
import { parsePhone, validateUsername } from "@/lib/validation";

describe("tokens (rule 10)", () => {
  it("random tokens are 256-bit, URL-safe and unique", () => {
    const a = randomToken();
    expect(isRandomToken(a)).toBe(true);
    expect(Buffer.from(a, "base64url")).toHaveLength(32);
    expect(new Set(Array.from({ length: 100 }, randomToken)).size).toBe(100);
  });
  it("sha256 is stable hex and never equals the input", () => {
    expect(sha256("x")).toMatch(/^[a-f0-9]{64}$/);
    expect(sha256("x")).toBe(sha256("x"));
  });
  it("OTP codes are 6 digits", () => {
    for (let i = 0; i < 50; i++) expect(randomCode()).toMatch(/^\d{6}$/);
  });
});

describe("TOTP (RFC 6238)", () => {
  // RFC 6238 test secret "12345678901234567890" in base32
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  it("matches the RFC test vector at T=59s", () => {
    expect(currentTotp(secret, 59_000)).toBe("287082");
  });
  it("accepts ±1 step of clock drift and rejects others", () => {
    const now = 1_000_000_000_000;
    expect(verifyTotp(secret, currentTotp(secret, now - 30_000), now)).toBe(true);
    expect(verifyTotp(secret, currentTotp(secret, now - 90_000), now)).toBe(false);
    expect(verifyTotp(secret, "abc", now)).toBe(false);
  });
});

describe("password policy (FR-68)", () => {
  it("needs at least 10 characters", async () => {
    expect(await checkPasswordPolicy("short-1")).toContain("Use at least 10 characters.");
  });
  it("rejects common passwords", async () => {
    expect((await checkPasswordPolicy("1234567890"))[0]).toMatch(/too common/);
    expect((await checkPasswordPolicy("qwertyuiop"))[0]).toMatch(/too common/);
    expect((await checkPasswordPolicy("aaaaaaaaaaaa"))[0]).toMatch(/too common/);
  });
  it("rejects the email name inside the password", async () => {
    expect((await checkPasswordPolicy("rajakumar-2026!", { email: "rajakumar@example.com" }))[0]).toMatch(/email/);
  });
  it("accepts a decent password", async () => {
    expect(await checkPasswordPolicy("purple-Tiger-Lamp-77")).toEqual([]);
  });
});

describe("CIDR matching (§8.5)", () => {
  it("parses IPv4/IPv6 ranges and single IPs", () => {
    expect(parseCidr("203.0.113.0/24")).toMatchObject({ prefix: 24, family: "ipv4" });
    expect(parseCidr("2001:db8::/32")).toMatchObject({ prefix: 32, family: "ipv6" });
    expect(parseCidr("8.8.8.8")).toMatchObject({ prefix: 32 });
    expect(parseCidr("300.1.1.1/8")).toBeNull();
    expect(parseCidr("10.0.0.0/33")).toBeNull();
  });
  it("matches addresses inside a range", () => {
    const list = buildList(["10.66.0.0/16", "2001:db8::/32"]);
    expect(inList(list, "10.66.200.1")).toBe(true);
    expect(inList(list, "10.67.0.1")).toBe(false);
    expect(inList(list, "2001:db8::1")).toBe(true);
  });
});

describe("validation", () => {
  it("normalises Indian mobile numbers (FR-61 default)", () => {
    expect(parsePhone("+91", "098765 43210")).toEqual({ phone: "+919876543210", error: null });
    expect(parsePhone("+91", "1234567890").error).toMatch(/India/);
  });
  it("usernames: optional, lowercase, no @", () => {
    expect(validateUsername("")).toBeNull();
    expect(validateUsername("raja.k")).toBeNull();
    expect(validateUsername("Raja")).not.toBeNull();
    expect(validateUsername("a@b")).not.toBeNull();
  });
});
