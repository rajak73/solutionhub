import { describe, expect, it } from "vitest";
import { productionEnvProblems } from "../../server/prod-env.mjs";
import { nextDailyRun } from "../../server/schedule.mjs";

const GOOD = {
  TRUSTED_IP_HEADER: "x-real-ip",
  TRUSTED_PROXY_CIDRS: "172.28.0.10/32",
  DATABASE_URL: "postgres://x",
  REDIS_URL: "redis://x",
  APP_URL: "https://solutionhub.in",
  MAIL_FROM: "SolutionHub <noreply@solutionhub.in>",
  SUPPORT_EMAIL: "support@solutionhub.in",
  IP_PROVIDER: "ipqs",
  IPQS_API_KEY: "k",
  MAIL_DRIVER: "resend",
  RESEND_API_KEY: "re_x",
  CAPTCHA_PROVIDER: "turnstile",
  TURNSTILE_SITE_KEY: "s",
  TURNSTILE_SECRET_KEY: "t",
  ANTHROPIC_API_KEY: "sk-ant-x",
};

describe("production start-up guard", () => {
  it("accepts a complete production config", () => {
    expect(productionEnvProblems(GOOD)).toEqual([]);
  });
  it("lists every problem: missing keys, dev-only providers, http URL, example.com", () => {
    const problems = productionEnvProblems({
      ...GOOD,
      TRUSTED_IP_HEADER: "",
      IPQS_API_KEY: "",
      MAIL_DRIVER: "console",
      CAPTCHA_PROVIDER: "mock",
      APP_URL: "http://x.in",
      SUPPORT_EMAIL: "support@example.com",
    });
    expect(problems.join("\n")).toMatch(/TRUSTED_IP_HEADER/);
    expect(problems.join("\n")).toMatch(/IPQS_API_KEY/);
    expect(problems.join("\n")).toMatch(/MAIL_DRIVER=console/);
    expect(problems.join("\n")).toMatch(/CAPTCHA_PROVIDER=mock/);
    expect(problems.join("\n")).toMatch(/https/);
    expect(problems.join("\n")).toMatch(/example\.com/);
    expect(productionEnvProblems({ ...GOOD, CAPTCHA_PROVIDER: "turnstile", TURNSTILE_SECRET_KEY: "" }).join()).toMatch(/TURNSTILE/);
    // section 7H: AI key required, mock AI refused
    expect(productionEnvProblems({ ...GOOD, ANTHROPIC_API_KEY: "" }).join()).toMatch(/ANTHROPIC_API_KEY/);
    expect(productionEnvProblems({ ...GOOD, AI_MOCK: "true" }).join()).toMatch(/AI_MOCK/);
  });
  it("test mode only relaxes the provider checks, never TRUSTED_IP_HEADER", () => {
    const local = { ...GOOD, APP_URL: "http://localhost:3200", SDAL_TEST_MODE: "true" };
    expect(productionEnvProblems({ ...local, MAIL_DRIVER: "console", CAPTCHA_PROVIDER: "mock" })).toEqual([]);
    expect(productionEnvProblems({ ...local, TRUSTED_IP_HEADER: "" }).join()).toMatch(/TRUSTED_IP_HEADER/);
  });
  it("refuses test mode on a real (non-localhost) APP_URL", () => {
    const problems = productionEnvProblems({ ...GOOD, SDAL_TEST_MODE: "true", MAIL_DRIVER: "console" }).join();
    expect(problems).toMatch(/SDAL_TEST_MODE=true is only allowed when APP_URL is localhost/);
    expect(productionEnvProblems({ ...GOOD, SDAL_TEST_MODE: "true", APP_URL: "http://127.0.0.1:3000" })).toEqual([]);
  });
  it("requires valid TRUSTED_PROXY_CIDRS alongside TRUSTED_IP_HEADER", () => {
    expect(productionEnvProblems({ ...GOOD, TRUSTED_PROXY_CIDRS: "" }).join()).toMatch(/TRUSTED_PROXY_CIDRS is not set/);
    expect(productionEnvProblems({ ...GOOD, TRUSTED_PROXY_CIDRS: "not-an-ip" }).join()).toMatch(/not an IP or CIDR/);
  });
});

describe("daily schedule (db:cleanup)", () => {
  it("runs later today, or tomorrow once the time has passed", () => {
    expect(nextDailyRun(new Date("2026-10-14T10:00:00Z"), "21:30").toISOString()).toBe("2026-10-14T21:30:00.000Z");
    expect(nextDailyRun(new Date("2026-10-14T21:30:00Z"), "21:30").toISOString()).toBe("2026-10-15T21:30:00.000Z");
    expect(nextDailyRun(new Date("2026-12-31T23:00:00Z"), "00:05").toISOString()).toBe("2027-01-01T00:05:00.000Z");
    expect(() => nextDailyRun(new Date(), "25:00")).toThrow();
  });
});
