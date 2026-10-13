import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { INTEGRATION_ENV } from "../setup/env";
import { BASE, Device, PASSWORD, bootstrapAdmin, db, email, provisionUser } from "../helpers/http";

const SOCKET_PORT = 3201;
const SOCKET_BASE = `http://localhost:${SOCKET_PORT}`;
let socketServer: ChildProcess;

function startServer(port: number, env: Record<string, string>) {
  const child = spawn("node", ["server.mjs", "-p", String(port)], { env: { ...process.env, ...INTEGRATION_ENV, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout?.on("data", (d) => (out += d));
  child.stderr?.on("data", (d) => (out += d));
  return { child, output: () => out };
}

async function waitUp(base: string) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(base + "/")).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${base} didn't start`);
}

const lastFailIp = async () =>
  (await db.query("SELECT ip FROM audit_log WHERE event = 'LOGIN_FAIL' ORDER BY id DESC LIMIT 1")).rows[0]?.ip as string;

const SPOOF = (ip: string) => ({ "x-forwarded-for": ip, "x-real-ip": ip, "cf-connecting-ip": ip, "true-client-ip": ip, "x-sdal-client-ip": ip });

beforeAll(async () => {
  // A second server with NO trusted header (socket-address mode). NODE_ENV=test because production refuses this.
  const s = startServer(SOCKET_PORT, { NODE_ENV: "test", TRUSTED_IP_HEADER: "" });
  socketServer = s.child;
  await waitUp(SOCKET_BASE);
});
afterAll(async () => {
  socketServer?.kill();
  await db.end();
});

describe("1. client IP can't be spoofed (NFR-02)", () => {
  it("production refuses to start without TRUSTED_IP_HEADER", async () => {
    const s = startServer(3209, { NODE_ENV: "production", TRUSTED_IP_HEADER: "" });
    const code = await new Promise<number | null>((resolve) => s.child.on("exit", resolve));
    expect(code).toBe(1);
    expect(s.output()).toMatch(/Refusing to start: TRUSTED_IP_HEADER is not set/);
  });

  describe("no TRUSTED_IP_HEADER: socket address only", () => {
    it("spoofed forwarding headers don't change the detected IP", async () => {
      const d = new Device("ignored-anyway");
      const r = await d.login(email("sock"), "wrong-password-1", {}, { base: SOCKET_BASE, headers: SPOOF("8.8.8.8") });
      expect(r.status).toBe(401);
      expect(["127.0.0.1", "::1"]).toContain(await lastFailIp());
    });

    it("spoofed headers don't open fresh IP rate-limit buckets", async () => {
      const d = new Device("ignored-anyway");
      let attempts = 0;
      let captcha = false;
      while (!captcha && attempts < 25) {
        attempts++;
        const ip = `100.${attempts}.${attempts}.${attempts}`; // a "new" IP every time
        const r = await d.login(email(`spray${attempts}`), "wrong-password-1", {}, { base: SOCKET_BASE, headers: SPOOF(ip) });
        captcha = r.json.captcha === true;
      }
      expect(captcha).toBe(true);
      expect(attempts).toBeLessThanOrEqual(20); // 20 failures per IP → CAPTCHA (FR-50)
    });

    it("a spoofed VPN header isn't believed either (socket is what counts)", async () => {
      const r = await new Device("x").post("/api/auth/forgot-password", { email: email("x") }, { base: SOCKET_BASE, headers: SPOOF("203.0.113.9") });
      expect(r.status).toBe(200);
    });
  });

  describe("TRUSTED_IP_HEADER set: only that header, only the proxy's entry", () => {
    it("spoofed X-Forwarded-For & co. don't change the detected IP", async () => {
      const d = new Device("10.61.0.1");
      await d.login(email("trusted"), "wrong-password-1", {}, { headers: SPOOF("8.8.8.8") });
      expect(await lastFailIp()).toBe("10.61.0.1");
    });

    it("can't bypass the VPN/Tor block", async () => {
      const vpn = new Device("203.0.113.9");
      expect((await vpn.login(email("vpn"), "x", {}, { headers: SPOOF("10.0.0.1") })).json.code).toBe("IP_BLOCKED");
      // a client-prepended "clean" hop is ignored: the proxy's (last) entry counts
      const chained = new Device("10.0.0.1, 203.0.113.9");
      expect((await chained.login(email("vpn2"), "x")).json.code).toBe("IP_BLOCKED");
    });

    it("can't bypass the IP rate limit", async () => {
      const d = new Device("10.62.0.1");
      let attempts = 0;
      let captcha = false;
      while (!captcha && attempts < 25) {
        attempts++;
        const r = await d.login(email(`spray-t${attempts}`), "wrong-password-1", {}, { headers: SPOOF(`100.64.${attempts}.1`) });
        captcha = r.json.captcha === true;
      }
      expect(attempts).toBe(20);
    });
  });
});

describe("2/3. production security headers", () => {
  it("CSP allows only Turnstile from outside, no 'unsafe-eval'; HSTS 1 year", async () => {
    const res = await fetch(`${BASE}/login`);
    const csp = res.headers.get("content-security-policy") ?? "";
    const directive = (name: string) => csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(name + " ")) ?? "";
    expect(directive("script-src")).not.toContain("unsafe-eval");
    for (const name of ["script-src", "frame-src", "connect-src"]) {
      expect(directive(name)).toContain("https://challenges.cloudflare.com");
      const external = directive(name).split(/\s+/).filter((t) => /^https?:|^wss?:/.test(t));
      expect(external).toEqual(["https://challenges.cloudflare.com"]);
    }
    expect(res.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
  });
});

describe("4. FR-50: 5 failures per account → CAPTCHA, identical for unknown emails", () => {
  it("the same 8 wrong attempts get byte-identical answers for a real and a made-up email", async () => {
    const admin = await bootstrapAdmin();
    const real = (await provisionUser(admin, new Device(), "enum")).email;
    const fake = email("nobody-here");
    const run = async (target: string, ip: string) => {
      const d = new Device(ip);
      const out: { status: number; body: string }[] = [];
      for (let i = 0; i < 8; i++) {
        const r = await d.login(target, `wrong-password-${i}`);
        out.push({ status: r.status, body: r.text });
      }
      return out;
    };
    const a = await run(real, "10.63.0.1");
    const b = await run(fake, "10.63.0.2");
    expect(a).toEqual(b);
    expect(JSON.parse(a[3].body).captcha).toBe(false);
    expect(JSON.parse(a[4].body)).toMatchObject({ code: "INVALID_CREDENTIALS", captcha: true }); // 5th failure
    expect(a[5].status).toBe(429); // CAPTCHA now required before the password is even checked
    expect(JSON.parse(a[5].body).code).toBe("CAPTCHA_REQUIRED");
  });

  it("the account limit follows the email across IPs", async () => {
    const target = email("roaming");
    let last: Record<string, unknown> = {};
    for (let i = 0; i < 5; i++) last = (await new Device(`10.64.0.${i + 1}`).login(target, "wrong-password-1")).json;
    expect(last.captcha).toBe(true);
    expect((await new Device("10.64.1.1").login(target, PASSWORD)).json.code).toBe("CAPTCHA_REQUIRED");
  });
});
