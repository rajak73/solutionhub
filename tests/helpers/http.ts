import pg from "pg";
import { INTEGRATION_ENV, INTEGRATION_PORT } from "../setup/env";
import { currentTotp } from "@/lib/totp";

export const BASE = `http://localhost:${INTEGRATION_PORT}`;
// BIGINT ids as numbers, same as the app.
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));
export const db = new pg.Pool({ connectionString: INTEGRATION_ENV.DATABASE_URL, max: 3 });

// Random start so separate test files never share an IP (rate limits are per IP).
let ipSeq = 1000 + Math.floor(Math.random() * 60000);
/** A "device": one browser profile with its own cookie jar, IP and user agent. */
export class Device {
  jar = new Map<string, string>();
  constructor(
    public ip = `10.${20 + ((ipSeq >> 16) & 63)}.${(ipSeq >> 8) & 255}.${(ipSeq++ & 255) || 1}`,
    public ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0 Safari/537.36",
    public fingerprint = "c".repeat(64),
  ) {}

  async req(
    method: string,
    path: string,
    body?: unknown,
    opts: { origin?: string | null; accept?: string; headers?: Record<string, string>; base?: string } = {},
  ) {
    const headers: Record<string, string> = {
      "x-test-client-ip": this.ip,
      "user-agent": this.ua,
      accept: opts.accept ?? "application/json",
      ...opts.headers,
    };
    if (opts.origin !== null) headers.origin = opts.origin ?? opts.base ?? BASE;
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch((opts.base ?? BASE) + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(";");
      const [name, ...v] = pair.split("=");
      const value = v.join("=");
      const expired = attrs.some((a) => /max-age=0/i.test(a.trim()) || /expires=thu, 01 jan 1970/i.test(a.trim()));
      if (expired || value === "") this.jar.delete(name.trim());
      else this.jar.set(name.trim(), value);
    }
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let json: Record<string, any> = {};
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, text, headers: res.headers };
  }
  post(path: string, body?: unknown, opts?: { origin?: string | null; accept?: string; headers?: Record<string, string>; base?: string }) {
    return this.req("POST", path, body ?? {}, opts);
  }
  get(path: string) {
    return this.req("GET", path);
  }
  login(email: string, password: string, extra: Record<string, unknown> = {}, opts?: { headers?: Record<string, string>; base?: string }) {
    return this.post("/api/auth/login", { email, password, fingerprint: this.fingerprint, ...extra }, opts);
  }
}

export async function lastEmail(to: string, kind?: string) {
  const { rows } = await db.query(
    `SELECT subject, body, kind FROM email_outbox WHERE to_email = $1 ${kind ? "AND kind = $2" : ""} ORDER BY id DESC LIMIT 1`,
    kind ? [to, kind] : [to],
  );
  return rows[0] as { subject: string; body: string; kind: string } | undefined;
}
export const otpFrom = (body = "") => /\b(\d{6})\b/.exec(body)?.[1] ?? "";
export const tokenFrom = (body = "") => /token=([A-Za-z0-9_-]{43})/.exec(body)?.[1] ?? "";

let seq = 0;
export const email = (tag: string) => `${tag}.${Date.now().toString(36)}${++seq}@example.com`;
export const phone = () => `98${String(Date.now()).slice(-6)}${String(++seq).padStart(2, "0")}`;
export const PASSWORD = "purple-Tiger-Lamp-77";

/** Full self-service path: request → OTP → admin approves → set password on `device`. */
export async function provisionUser(admin: Device, device: Device, tag = "user") {
  const e = email(tag);
  const anon = new Device();
  const p = phone();
  await anon.post("/api/access-requests/otp", { email: e, dialCode: "+91", phone: p });
  const code = otpFrom((await lastEmail(e, "OTP"))?.body);
  const r = await anon.post("/api/access-requests", { fullName: "Test Person", email: e, dialCode: "+91", phone: p, emailOtp: code, captchaToken: "mock-captcha-ok" });
  if (r.status !== 202) throw new Error(`request failed: ${r.status} ${r.text}`);
  const { rows } = await db.query("SELECT id FROM access_requests WHERE email = $1 AND status = 'PENDING'", [e]);
  const ap = await admin.post(`/api/admin/access-requests/${rows[0].id}/approve`, { note: "approved in test" });
  if (ap.status !== 201) throw new Error(`approve failed: ${ap.status} ${ap.text}`);
  const set = await device.post("/api/auth/set-password", { token: tokenFrom((await lastEmail(e, "SET_PASSWORD"))?.body), password: PASSWORD, fingerprint: device.fingerprint });
  if (set.status !== 200) throw new Error(`set-password failed: ${set.status} ${set.text}`);
  return { email: e, deviceToken: set.json.deviceToken as string };
}

/** Bootstraps an admin with the CLI, sets the password, and passes 2FA. */
export async function bootstrapAdmin(): Promise<Device> {
  const { execFileSync } = await import("node:child_process");
  const adminEmail = email("admin");
  const out = execFileSync("node", ["scripts/create-admin.mjs", "--email", adminEmail, "--name", "Admin Person", "--phone", `+91${phone()}`], {
    env: { ...process.env, ...INTEGRATION_ENV },
  }).toString();
  const admin = new Device("10.99.0.1");
  const set = await admin.post("/api/auth/set-password", { token: tokenFrom(out), password: PASSWORD, fingerprint: admin.fingerprint });
  if (set.status !== 200) throw new Error(`admin set-password failed: ${set.text}`);
  const setup = await admin.get("/api/admin/2fa/setup");
  const verify = await admin.post("/api/admin/2fa/verify", { code: currentTotp(setup.json.secret as string) });
  if (verify.status !== 200) throw new Error(`2FA failed: ${verify.text}`);
  return admin;
}
