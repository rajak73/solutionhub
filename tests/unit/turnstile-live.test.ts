import { describe, expect, it, vi } from "vitest";

// Calls Cloudflare with its official test keys (free, always-pass / always-fail).
// Opt-in: RUN_NETWORK_TESTS=1 npm run test:unit
const run = process.env.RUN_NETWORK_TESTS === "1" ? describe : describe.skip;

run("Turnstile server-side verification (real Cloudflare endpoint)", () => {
  async function verifyWith(secret: string) {
    vi.resetModules();
    vi.stubEnv("CAPTCHA_PROVIDER", "turnstile");
    vi.stubEnv("TURNSTILE_SECRET_KEY", secret);
    const { verifyCaptcha } = await import("@/lib/captcha");
    return verifyCaptcha("XXXX.DUMMY.TOKEN.XXXX", "198.51.100.1");
  }
  it("always-pass test secret → accepted", async () => {
    expect(await verifyWith("1x0000000000000000000000000000000AA")).toBe(true);
  });
  it("always-fail test secret → refused", async () => {
    expect(await verifyWith("2x0000000000000000000000000000000AA")).toBe(false);
  });
});
