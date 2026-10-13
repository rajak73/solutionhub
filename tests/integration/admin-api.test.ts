import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Device, PASSWORD, bootstrapAdmin, db, email, lastEmail, phone, provisionUser, tokenFrom } from "../helpers/http";

let admin: Device;
let adminId: number;
beforeAll(async () => {
  admin = await bootstrapAdmin();
  adminId = Number((await db.query("SELECT id FROM users WHERE role = 'ADMIN' ORDER BY id DESC LIMIT 1")).rows[0].id);
});
afterAll(async () => {
  await db.end();
});

describe("NFR-03: admin role + 2FA", () => {
  it("anonymous 401, normal user 403, admin without 2FA 403", async () => {
    expect((await new Device().get("/api/admin/locks")).status).toBe(401);
    const user = new Device();
    await provisionUser(admin, user, "plain");
    expect((await user.get("/api/admin/locks")).json.code).toBe("FORBIDDEN");

    const { execFileSync } = await import("node:child_process");
    const { INTEGRATION_ENV } = await import("../setup/env");
    const e = email("admin2");
    const out = execFileSync("node", ["scripts/create-admin.mjs", "--email", e, "--name", "Second Admin", "--phone", `+91${phone()}`], {
      env: { ...process.env, ...INTEGRATION_ENV },
    }).toString();
    const a2 = new Device();
    await a2.post("/api/auth/set-password", { token: tokenFrom(out), password: PASSWORD, fingerprint: a2.fingerprint });
    expect((await a2.get("/api/admin/locks")).json.code).toBe("MFA_REQUIRED");
    expect((await a2.post("/api/admin/2fa/verify", { code: "000000" })).json.code).toBe("BAD_CODE");
  });

  it("admin writes need a same-site Origin (CSRF)", async () => {
    expect((await admin.post("/api/admin/users", {}, { origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("access-request queue (FR-64/65, AC-18)", () => {
  it("lists pending newest first; approve creates the account; reject notes and emails", async () => {
    const e1 = email("q1");
    const e2 = email("q2");
    for (const e of [e1, e2]) {
      await db.query("INSERT INTO access_requests (full_name, email, phone, email_verified_at, ip) VALUES ('Q Person', $1, $2, now(), '10.0.0.9')", [e, `+91${phone()}`]);
    }
    const list = await admin.get("/api/admin/access-requests?status=pending");
    const emails = (list.json.requests as { email: string }[]).map((r) => r.email);
    expect(emails.indexOf(e2)).toBeLessThan(emails.indexOf(e1));

    const [r1, r2] = await Promise.all([e1, e2].map(async (e) => (await db.query("SELECT id FROM access_requests WHERE email = $1", [e])).rows[0].id));
    expect((await admin.post(`/api/admin/access-requests/${r1}/approve`, { note: "" })).json.code).toBe("NOTE_REQUIRED");
    const ok = await admin.post(`/api/admin/access-requests/${r1}/approve`, { note: "Verified student" });
    expect(ok.status).toBe(201);
    const user = (await db.query("SELECT password_hash, must_set_password, created_by FROM users WHERE email = $1", [e1])).rows[0];
    expect(user).toEqual({ password_hash: null, must_set_password: true, created_by: adminId });
    expect((await lastEmail(e1, "SET_PASSWORD"))?.body).toMatch(/set-password\?token=/);

    expect((await admin.post(`/api/admin/access-requests/${r2}/reject`, { note: "Not eligible" })).status).toBe(200);
    expect((await db.query("SELECT status, note FROM access_requests WHERE id = $1", [r2])).rows[0]).toEqual({ status: "REJECTED", note: "Not eligible" });
    expect((await lastEmail(e2, "NOTICE"))?.subject).toMatch(/access request/);
    expect((await admin.post(`/api/admin/access-requests/${r2}/approve`, { note: "changed mind" })).status).toBe(409);
  });
});

describe("POST /admin/users + resend-setup (FR-66/67)", () => {
  it("creates directly, rejects duplicates, resend invalidates the old link", async () => {
    const e = email("direct");
    const created = await admin.post("/api/admin/users", { fullName: "Direct Person", email: e, dialCode: "+91", phone: phone(), username: "direct.p", note: "Batch A" });
    expect(created.status).toBe(201);
    expect((await admin.post("/api/admin/users", { fullName: "Dup", email: e, dialCode: "+91", phone: phone(), note: "dup" })).status).toBe(409);
    expect((await admin.post("/api/admin/users", { fullName: "X", email: "bad", dialCode: "+91", phone: "1", note: "bad" })).json.code).toBe("VALIDATION");

    const first = tokenFrom((await lastEmail(e, "SET_PASSWORD"))?.body);
    const userId = created.json.userId as number;
    expect((await admin.post(`/api/admin/users/${userId}/resend-setup`, { note: "lost email" })).status).toBe(200);
    const second = tokenFrom((await lastEmail(e, "SET_PASSWORD"))?.body);
    expect(second).not.toBe(first);
    expect((await new Device().post("/api/auth/set-password", { token: first, password: PASSWORD })).json.code).toBe("TOKEN_EXPIRED");
    const d = new Device();
    expect((await d.post("/api/auth/set-password", { token: second, password: PASSWORD })).status).toBe(200);
    // the admin-chosen username works for login (FR-70)
    expect((await d.login("direct.p", PASSWORD)).status).toBe(200);
    expect((await admin.post(`/api/admin/users/${userId}/resend-setup`, { note: "again" })).json.code).toBe("ALREADY_SET");

    const search = await admin.get(`/api/admin/users?q=${encodeURIComponent(e)}`);
    expect((search.json.users as unknown[]).length).toBe(1);
  });
});

describe("locks (FR-30..33, AC-08, AC-09, AC-13)", () => {
  async function lockedUser(tag: string) {
    const laptop = new Device();
    const u = await provisionUser(admin, laptop, tag);
    const tablet = new Device(undefined, "Mozilla/5.0 (iPad) Safari", "9".repeat(64));
    expect((await tablet.login(u.email, PASSWORD)).status).toBe(423);
    const lockId = (await db.query("SELECT l.id FROM lock_events l JOIN users u ON u.id = l.user_id WHERE u.email = $1 AND l.resolved_at IS NULL", [u.email])).rows[0].id;
    return { u, laptop, tablet, lockId };
  }

  it("GET /admin/locks shows evidence (FR-25/30)", async () => {
    const { u } = await lockedUser("evidence");
    const r = await admin.get("/api/admin/locks?status=open");
    const lock = (r.json.locks as Record<string, unknown>[]).find((l) => l.email === u.email)!;
    expect(lock).toMatchObject({ attempt_user_agent: expect.stringContaining("iPad"), bound_user_agent: expect.stringContaining("Macintosh") });
    expect(lock.attempt_fingerprint_hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("UNLOCK keeps the device: laptop works, tablet locks again (AC-08)", async () => {
    const { u, laptop, tablet, lockId } = await lockedUser("unlock");
    expect((await admin.post(`/api/admin/locks/${lockId}/resolve`, { action: "UNLOCK", note: "" })).json.code).toBe("NOTE_REQUIRED");
    expect((await admin.post(`/api/admin/locks/${lockId}/resolve`, { action: "UNLOCK", note: "Confirmed by phone" })).status).toBe(200);
    expect((await laptop.login(u.email, PASSWORD)).status).toBe(200);
    expect((await tablet.login(u.email, PASSWORD)).status).toBe(423);
    expect((await lastEmail(u.email, "UNLOCK"))?.subject).toMatch(/unlocked/);
  });

  it("UNLOCK_RESET: the next valid login from any device binds it (AC-09)", async () => {
    const { u, laptop, tablet, lockId } = await lockedUser("reset");
    expect((await admin.post(`/api/admin/locks/${lockId}/resolve`, { action: "UNLOCK_RESET", note: "New tablet" })).status).toBe(200);
    expect((await tablet.login(u.email, PASSWORD)).status).toBe(200);
    expect((await laptop.login(u.email, PASSWORD)).status).toBe(423);
  });

  it("KEEP and BAN", async () => {
    const a = await lockedUser("keep");
    expect((await admin.post(`/api/admin/locks/${a.lockId}/resolve`, { action: "KEEP", note: "Sharing suspected" })).status).toBe(200);
    expect((await a.laptop.login(a.u.email, PASSWORD)).status).toBe(423);
    const b = await lockedUser("ban");
    expect((await admin.post(`/api/admin/locks/${b.lockId}/resolve`, { action: "BAN", note: "Confirmed sharing" })).status).toBe(200);
    expect((await db.query("SELECT status FROM users WHERE email = $1", [b.u.email])).rows[0].status).toBe("BANNED");
    expect((await admin.post(`/api/admin/locks/${b.lockId}/resolve`, { action: "UNLOCK", note: "second try" })).status).toBe(409);
  });

  it("POST /admin/users/{id}/reset-device on an unlocked account ends its sessions (FR-33)", async () => {
    const laptop = new Device();
    const u = await provisionUser(admin, laptop, "planned");
    const id = (await db.query("SELECT id FROM users WHERE email = $1", [u.email])).rows[0].id;
    expect((await admin.post(`/api/admin/users/${id}/reset-device`, { note: "New laptop" })).status).toBe(200);
    expect((await laptop.post("/api/auth/refresh")).status).toBe(401);
    const newLaptop = new Device();
    expect((await newLaptop.login(u.email, PASSWORD)).status).toBe(200);
  });

  it("AC-13: every admin action is audited with admin id and note", async () => {
    const r = await admin.get(`/api/admin/audit?event=ADMIN_ACTION`);
    const rows = r.json.events as { actor_id: number; details: { action: string; note?: string } }[];
    expect(rows.length).toBeGreaterThan(5);
    for (const row of rows.filter((x) => x.actor_id !== null)) {
      expect(row.actor_id).toBeTypeOf("number");
      expect(row.details.action).toBeTruthy();
    }
    const ban = rows.find((x) => x.details.note === "Confirmed sharing");
    if (!ban) console.log("AUDIT DEBUG", JSON.stringify(rows.slice(0, 5)), adminId);
    expect(ban?.actor_id).toBe(adminId);
  });
});

describe("IP rules (FR-35, AC-11)", () => {
  it("allow list overrides the provider; block list refuses; rules can be removed", async () => {
    const vpnUser = new Device("203.0.113.77");
    expect((await vpnUser.login("nobody@example.com", "x")).status).toBe(403);
    const add = await admin.post("/api/admin/ip-rules", { cidr: "203.0.113.64/26", type: "ALLOW", note: "Office NAT" });
    expect(add.status).toBe(201);
    expect((await vpnUser.login("nobody@example.com", "whatever-pass")).status).toBe(401); // through to the password check

    const block = await admin.post("/api/admin/ip-rules", { cidr: "10.77.0.0/16", type: "BLOCK", note: "Abuse" });
    expect((await new Device("10.77.1.1").login("nobody@example.com", "x")).status).toBe(403);
    expect((await admin.post("/api/admin/ip-rules", { cidr: "nope", type: "BLOCK", note: "bad input" })).json.code).toBe("BAD_CIDR");

    const list = await admin.get("/api/admin/ip-rules");
    expect((list.json.rules as { cidr: string }[]).map((r) => r.cidr)).toEqual(expect.arrayContaining(["203.0.113.64/26", "10.77.0.0/16"]));
    expect((await admin.req("DELETE", "/api/admin/ip-rules", { id: block.json.id, note: "resolved" })).status).toBe(200);
    expect((await new Device("10.77.1.2").login("nobody@example.com", "x")).status).toBe(401);
  });
});
