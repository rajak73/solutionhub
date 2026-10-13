import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BASE, Device, PASSWORD, bootstrapAdmin, db, email, lastEmail, otpFrom, phone, provisionUser, tokenFrom } from "../helpers/http";

let admin: Device;
beforeAll(async () => {
  admin = await bootstrapAdmin();
});
afterAll(async () => {
  await db.end();
});

const status = async (e: string) => (await db.query("SELECT status FROM users WHERE email = $1", [e])).rows[0]?.status;
const auditCount = async (event: string, e?: string) =>
  Number(
    (
      await db.query(
        `SELECT count(*) n FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE a.event = $1 ${e ? "AND u.email = $2" : ""}`,
        e ? [event, e] : [event],
      )
    ).rows[0].n,
  );

describe("AC-15: no self-signup, no social login", () => {
  it("there is no signup page or route", async () => {
    expect((await fetch(`${BASE}/signup`)).status).toBe(404);
    expect((await fetch(`${BASE}/api/auth/signup`, { method: "POST" })).status).toBe(404);
  });
  it("public pages offer only Log in and Request access", async () => {
    for (const path of ["/", "/login"]) {
      const html = (await (await fetch(BASE + path)).text()).toLowerCase();
      expect(html).not.toMatch(/sign ?up|continue with google|login with google|gmail|oauth/);
      expect(html).toContain("request access");
    }
  });
});

describe("NFR-04 CSRF", () => {
  it("POSTs without a same-site Origin are refused", async () => {
    const d = new Device();
    expect((await d.post("/api/auth/login", { email: "x@example.com", password: "y" }, { origin: null })).json.code).toBe("CSRF");
    expect((await d.post("/api/auth/login", { email: "x@example.com", password: "y" }, { origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("POST /access-requests/otp + /access-requests (FR-61..63, AC-16, AC-17)", () => {
  it("verified request is saved PENDING; repeats get 'already pending'", async () => {
    const d = new Device();
    const e = email("req");
    const p = phone();
    expect((await d.post("/api/access-requests/otp", { email: e, dialCode: "+91", phone: p })).status).toBe(200);
    const code = otpFrom((await lastEmail(e, "OTP"))?.body);
    expect(code).toMatch(/^\d{6}$/);

    const base = { fullName: "Asha Verma", email: e, dialCode: "+91", phone: p, organisation: "DPS", reason: "JEE prep" };
    expect((await d.post("/api/access-requests", { ...base, emailOtp: code })).json.code).toBe("CAPTCHA_FAILED");
    expect((await d.post("/api/access-requests", { ...base, emailOtp: "000000", captchaToken: "mock-captcha-ok" })).json.code).toBe("OTP_INVALID");
    const ok = await d.post("/api/access-requests", { ...base, emailOtp: code, captchaToken: "mock-captcha-ok" });
    expect(ok.status).toBe(202);
    const { rows } = await db.query("SELECT status, email_verified_at FROM access_requests WHERE email = $1", [e]);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("PENDING");

    const again = await new Device().post("/api/access-requests/otp", { email: e, dialCode: "+91", phone: phone() });
    expect(again.status).toBe(409);
    expect(again.json.error).toMatch(/already pending/);
    expect(await auditCount("ACCESS_REQUEST_SUBMITTED")).toBeGreaterThan(0);
  });

  it("an email that already has an account gets the same answer, without saving a request", async () => {
    const d = new Device();
    const existing = (await db.query("SELECT email FROM users LIMIT 1")).rows[0].email;
    await d.post("/api/access-requests/otp", { email: existing, dialCode: "+91", phone: phone() });
    const code = otpFrom((await lastEmail(existing, "OTP"))?.body);
    const r = await d.post("/api/access-requests", { fullName: "Someone", email: existing, dialCode: "+91", phone: phone(), emailOtp: code, captchaToken: "mock-captcha-ok" });
    expect(r.status).toBe(202);
    expect(r.json.message).toMatch(/Log in or Forgot password/);
    expect((await db.query("SELECT count(*) n FROM access_requests WHERE email = $1", [existing])).rows[0].n).toBe(0);
  });

  it("3 requests per IP per hour", async () => {
    const d = new Device();
    const codes = [];
    for (let i = 0; i < 4; i++) {
      const r = await d.post("/api/access-requests", { fullName: "Rate Limit", email: email("rl"), dialCode: "+91", phone: phone(), emailOtp: "000000", captchaToken: "mock-captcha-ok" });
      codes.push(r.status);
    }
    expect(codes.slice(0, 3)).toEqual([400, 400, 400]);
    expect(codes[3]).toBe(429);
  });

  it("network check runs first (FR-03)", async () => {
    const vpn = new Device("203.0.113.40");
    expect((await vpn.post("/api/access-requests/otp", { email: email("vpn"), dialCode: "+91", phone: phone() })).json.code).toBe("IP_BLOCKED");
  });
});

describe("POST /auth/set-password (FR-67/68, AC-18..20)", () => {
  it("logs in, binds this browser, and the link can't be reused", async () => {
    const d = new Device();
    const u = await provisionUser(admin, d, "setpw");
    const cookies = [...d.jar.keys()].sort();
    expect(cookies).toEqual(["device", "sdal_at", "sdal_rt"]);
    expect((await db.query("SELECT count(*) n FROM devices d JOIN users u ON u.id = d.user_id WHERE u.email = $1", [u.email])).rows[0].n).toBe(1);
    const token = tokenFrom((await lastEmail(u.email, "SET_PASSWORD"))?.body);
    const reuse = await new Device().post("/api/auth/set-password", { token, password: PASSWORD });
    expect(reuse.json.code).toBe("TOKEN_USED");
    expect((await lastEmail(u.email, "NOTICE"))?.subject).toMatch(/active on this device/);
  });

  it("expired link: refused, no account change (AC-20)", async () => {
    const e = email("late");
    await admin.post("/api/admin/users", { fullName: "Late Person", email: e, dialCode: "+91", phone: phone(), note: "direct" });
    const token = tokenFrom((await lastEmail(e, "SET_PASSWORD"))?.body);
    await db.query("UPDATE password_tokens SET expires_at = now() - interval '1 minute' WHERE token_hash = encode(sha256($1::bytea), 'hex')", [token]);
    const r = await new Device().post("/api/auth/set-password", { token, password: PASSWORD });
    expect(r.status).toBe(410);
    expect(r.json.code).toBe("TOKEN_EXPIRED");
    expect((await db.query("SELECT must_set_password, password_hash FROM users WHERE email = $1", [e])).rows[0]).toEqual({ must_set_password: true, password_hash: null });
    expect(await (await fetch(`${BASE}/set-password?token=${token}`)).text()).toContain("Link expired");
  });

  it("weak passwords are refused (min 10, not common)", async () => {
    const e = email("weak");
    await admin.post("/api/admin/users", { fullName: "Weak Person", email: e, dialCode: "+91", phone: phone(), note: "direct" });
    const token = tokenFrom((await lastEmail(e, "SET_PASSWORD"))?.body);
    expect((await new Device().post("/api/auth/set-password", { token, password: "1234567890" })).json.code).toBe("WEAK_PASSWORD");
  });
});

describe("POST /auth/login (§8.3)", () => {
  it("200 / 401 / 403 / 423 / 429 paths", async () => {
    const laptop = new Device();
    const u = await provisionUser(admin, laptop, "login");

    // device cookie: HttpOnly, SameSite=Strict, ~400 days (FR-11)
    const res = await laptop.login(u.email, PASSWORD);
    expect(res.status).toBe(200);
    const deviceCookie = res.headers.getSetCookie().find((c) => c.startsWith("device="))!;
    expect(deviceCookie).toMatch(/HttpOnly/i);
    expect(deviceCookie).toMatch(/SameSite=strict/i);
    expect(Number(/Max-Age=(\d+)/i.exec(deviceCookie)![1])).toBe(400 * 86400);

    // 401: wrong password from another device never locks (AC-06)
    const tablet = new Device(undefined, "Mozilla/5.0 (iPad) Safari", "d".repeat(64));
    expect((await tablet.login(u.email, "wrong-password-1")).status).toBe(401);
    expect(await status(u.email)).toBe("ACTIVE");

    // 403 before the password is checked (AC-10)
    const fails = await auditCount("LOGIN_FAIL", u.email);
    const vpn = new Device("198.51.100.7");
    const blocked = await vpn.login(u.email, PASSWORD);
    expect(blocked.status).toBe(403);
    expect(blocked.json.error).toMatch(/not allowed from this network/);
    expect(await auditCount("LOGIN_FAIL", u.email)).toBe(fails);

    // the IndexedDB copy restores a lost cookie (FR-11)
    laptop.jar.delete("device");
    expect((await laptop.login(u.email, PASSWORD, { deviceToken: u.deviceToken })).status).toBe(200);
    expect(laptop.jar.has("device")).toBe(true);

    // 423: correct password from the tablet locks (AC-03); bound device then refused (AC-07)
    const locked = await tablet.login(u.email, PASSWORD);
    expect(locked.status).toBe(423);
    expect(locked.json.error).toBe("Account locked. Contact support.");
    expect(await status(u.email)).toBe("LOCKED");
    expect((await laptop.login(u.email, PASSWORD)).status).toBe(423);
    expect((await lastEmail(u.email, "LOCK"))?.subject).toMatch(/locked/);
  });

  it("429: CAPTCHA after 5 failures, then accepted with a CAPTCHA token", async () => {
    const d = new Device();
    const u = await provisionUser(admin, d, "captcha");
    for (let i = 0; i < 5; i++) await d.login(u.email, "wrong-password-1");
    const need = await d.login(u.email, PASSWORD);
    expect(need.status).toBe(429);
    expect(need.json).toMatchObject({ code: "CAPTCHA_REQUIRED", captcha: true });
    expect((await d.login(u.email, PASSWORD, { captchaToken: "mock-captcha-ok" })).status).toBe(200);
  });
});

describe("sessions: POST /auth/refresh, proxy refresh, POST /auth/logout (FR-40..42)", () => {
  it("refresh rotates; a page load with an expired access token refreshes in the proxy", async () => {
    const d = new Device();
    await provisionUser(admin, d, "refresh");
    const rt = d.jar.get("sdal_rt");
    const r = await d.post("/api/auth/refresh");
    expect(r.status).toBe(200);
    expect(d.jar.get("sdal_rt")).not.toBe(rt);

    d.jar.delete("sdal_at"); // access token expired
    const page = await d.get("/");
    expect(d.jar.has("sdal_at")).toBe(true);
    expect(page.text).toContain("Log out");
  });

  it("logout ends the session server-side", async () => {
    const d = new Device();
    await provisionUser(admin, d, "logout");
    const rt = d.jar.get("sdal_rt")!;
    expect((await d.post("/api/auth/logout")).status).toBe(200);
    const replay = new Device(d.ip);
    replay.jar.set("sdal_rt", rt);
    expect((await replay.post("/api/auth/refresh")).status).toBe(401);
    // HTML form logout redirects home
    const d2 = new Device();
    await provisionUser(admin, d2, "logout2");
    const html = await d2.post("/api/auth/logout", undefined, { accept: "text/html" });
    expect(html.status).toBe(303);
  });

  it("refresh is refused for LOCKED accounts (FR-42)", async () => {
    const d = new Device();
    const u = await provisionUser(admin, d, "locked-refresh");
    await db.query("UPDATE users SET status = 'LOCKED' WHERE email = $1", [u.email]);
    const r = await d.post("/api/auth/refresh");
    expect(r.status).toBe(401);
    expect(r.json.reason).toBe("LOCKED");
  });
});

describe("GET /auth/ws force_logout (FR-23, NFR-06)", () => {
  it("an open session hears about the lock within 5 seconds", async () => {
    const laptop = new Device();
    const u = await provisionUser(admin, laptop, "ws");
    const ctrl = new AbortController();
    const res = await fetch(`${BASE}/api/auth/ws`, {
      headers: { cookie: [...laptop.jar].map(([k, v]) => `${k}=${v}`).join("; "), "x-test-client-ip": laptop.ip },
      signal: ctrl.signal,
    });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const t0 = Date.now();
    const tablet = new Device(undefined, "Mozilla/5.0 (iPad) Safari", "e".repeat(64));
    expect((await tablet.login(u.email, PASSWORD)).status).toBe(423);

    let text = "";
    while (!text.includes("force_logout")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    ctrl.abort();
    expect(text).toMatch(/event: force_logout\ndata: LOCKED/);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("401 without a session", async () => {
    expect((await new Device().get("/api/auth/ws")).status).toBe(401);
  });
});

describe("POST /auth/unlock-request (FR-34)", () => {
  it("same answer for any email; tickets only for locked accounts", async () => {
    const d = new Device();
    const u = await provisionUser(admin, d, "unlockreq");
    await db.query("UPDATE users SET status = 'LOCKED' WHERE email = $1", [u.email]);
    const a = await d.post("/api/auth/unlock-request", { email: u.email, message: "I switched browsers by mistake" });
    const b = await d.post("/api/auth/unlock-request", { email: email("nobody"), message: "I switched browsers by mistake" });
    expect([a.status, b.status]).toEqual([202, 202]);
    expect(a.json.message).toBe(b.json.message);
    expect((await db.query("SELECT count(*) n FROM unlock_requests r JOIN users u ON u.id = r.user_id WHERE u.email = $1", [u.email])).rows[0].n).toBe(1);
  });
});

describe("POST /auth/forgot-password + /auth/reset-password (FR-69, AC-21)", () => {
  it("generic response; reset changes only the password; another device still locks", async () => {
    const laptop = new Device();
    const u = await provisionUser(admin, laptop, "reset");
    const unknown = await new Device().post("/api/auth/forgot-password", { email: email("ghost") });
    const known = await new Device().post("/api/auth/forgot-password", { email: u.email });
    expect(unknown.json.message).toBe(known.json.message);

    const phoneDevice = new Device(undefined, "Mozilla/5.0 (Android) Chrome", "f".repeat(64));
    const token = tokenFrom((await lastEmail(u.email, "RESET_PASSWORD"))?.body);
    expect((await phoneDevice.post("/api/auth/reset-password", { token, password: "brand-New-Secret-91" })).status).toBe(200);
    expect((await phoneDevice.post("/api/auth/reset-password", { token, password: "brand-New-Secret-91" })).json.code).toBe("TOKEN_USED");
    const login = await phoneDevice.login(u.email, "brand-New-Secret-91");
    expect(login.status).toBe(423); // AC-21
    expect(await status(u.email)).toBe("LOCKED");

    // reset is refused while LOCKED
    await db.query("UPDATE users SET status = 'ACTIVE' WHERE email = $1", [u.email]);
    await new Device().post("/api/auth/forgot-password", { email: u.email });
    const t2 = tokenFrom((await lastEmail(u.email, "RESET_PASSWORD"))?.body);
    await db.query("UPDATE users SET status = 'LOCKED' WHERE email = $1", [u.email]);
    expect((await new Device().post("/api/auth/reset-password", { token: t2, password: "another-Secret-55" })).status).toBe(423);
  });
});
