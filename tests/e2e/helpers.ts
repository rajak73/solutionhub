import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import pg from "pg";
import { E2E_ENV, E2E_PORT } from "../setup/env";

export const BASE = `http://localhost:${E2E_PORT}`;
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));
// Shared by every spec file in the worker process; idle connections let the process exit, so no spec ends it.
export const db = new pg.Pool({ connectionString: E2E_ENV.DATABASE_URL, max: 3, allowExitOnIdle: true });
export const PASSWORD = "purple-Tiger-Lamp-77";

export const UA = {
  laptopChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  laptopFirefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:142.0) Gecko/20100101 Firefox/142.0",
  tablet: "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  androidTablet: "Mozilla/5.0 (Linux; Android 15; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
};

let ipSeq = 1;
let seq = 0;
export const uniqueEmail = (tag: string) => `${tag}.${Date.now().toString(36)}${++seq}@example.com`;
export const uniquePhone = () => `9${String(Date.now()).slice(-7)}${String(++seq % 100).padStart(2, "0")}`;

export type Device = { ctx: BrowserContext; page: Page; ip: string; setIp(ip: string): Promise<void> };

// Every profile a test opens; closed after each test except the long-lived ones it keeps.
const opened = new Set<BrowserContext>();
export async function closeAllExcept(keep: (Device | undefined)[]) {
  const keepSet = new Set(keep.filter(Boolean).map((d) => d!.ctx));
  await Promise.all([...opened].filter((c) => !keepSet.has(c)).map((c) => c.close().catch(() => {})));
  for (const c of [...opened]) if (!keepSet.has(c)) opened.delete(c);
}

/** One "device" = one browser profile (own cookies + IndexedDB) with its own IP and user agent. */
export async function device(browser: Browser, ua = UA.laptopChrome, ip = `10.30.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`): Promise<Device> {
  const ctx = await browser.newContext({ userAgent: ua, extraHTTPHeaders: { "x-test-client-ip": ip }, viewport: { width: 1280, height: 900 } });
  opened.add(ctx);
  const page = await ctx.newPage();
  const d: Device = {
    ctx,
    page,
    ip,
    async setIp(newIp) {
      d.ip = newIp;
      await ctx.setExtraHTTPHeaders({ "x-test-client-ip": newIp });
    },
  };
  return d;
}

export async function lastEmail(to: string, kind: string) {
  const { rows } = await db.query("SELECT subject, body FROM email_outbox WHERE to_email = $1 AND kind = $2 ORDER BY id DESC LIMIT 1", [to, kind]);
  return rows[0] as { subject: string; body: string } | undefined;
}
export const linkFrom = (body = "") => /(\/(?:set|reset)-password\?token=[A-Za-z0-9_-]{43})/.exec(body)?.[1] ?? "";
export const otpFrom = (body = "") => /\b(\d{6})\b/.exec(body)?.[1] ?? "";

export async function q<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  return (await db.query(sql, params)).rows as T[];
}
export const userStatus = async (email: string) => (await q<{ status: string }>("SELECT status FROM users WHERE email = $1", [email]))[0]?.status;
export const deviceCount = async (email: string) =>
  (await q<{ n: number }>("SELECT count(*)::int n FROM devices d JOIN users u ON u.id = d.user_id WHERE u.email = $1", [email]))[0].n;
export const auditCount = async (email: string, event: string) =>
  (await q<{ n: number }>("SELECT count(*)::int n FROM audit_log a JOIN users u ON u.id = a.user_id WHERE u.email = $1 AND a.event = $2", [email, event]))[0].n;

/** Waits for hydration so client handlers are attached before typing. */
export async function open(page: Page, path: string) {
  try {
    await page.goto(path, { waitUntil: "load" });
  } catch (err) {
    // The app may navigate on its own at the same moment (e.g. the session watcher after logout).
    if (!String(err).includes("interrupted by another navigation")) throw err;
    await page.waitForLoadState("load");
    await page.goto(path, { waitUntil: "load" });
  }
  await page.waitForTimeout(400);
}

export async function login(page: Page, email: string, password = PASSWORD): Promise<"home" | "locked" | "blocked" | string> {
  await open(page, "/login");
  await page.fill("#email", email);
  await page.fill("#password", password);
  const result = await submitLogin(page);
  // FR-50: after repeated failures a CAPTCHA appears; tick it and try once more, like a person would.
  if (typeof result === "string" && /robot/.test(result)) {
    await page.getByLabel("I'm not a robot").check();
    await page.fill("#password", password);
    return submitLogin(page);
  }
  return result;
}

async function submitLogin(page: Page) {
  await page.click("main button[type=submit]");
  return Promise.race([
    page.waitForURL((u) => u.pathname === "/locked", { timeout: 15_000 }).then(() => "locked"),
    page.waitForURL((u) => u.pathname === "/blocked", { timeout: 15_000 }).then(() => "blocked"),
    page.waitForSelector("header >> text=Log out", { timeout: 15_000 }).then(() => "home"),
    page.waitForSelector("main form [role=alert]", { timeout: 15_000 }).then((el) => el.innerText()),
  ]);
}

export async function setPasswordVia(page: Page, link: string, password = PASSWORD) {
  await open(page, link);
  await page.fill("#password", password);
  await page.fill("#confirm", password);
  await page.click("main button[type=submit]");
}

export function totp(b32: string, at = Date.now()) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let val = 0;
  const out: number[] = [];
  for (const ch of b32) {
    val = (val << 5) | A.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((val >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", Buffer.from(out)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}

/** Admin in a real browser: CLI → set-password page → 2FA setup page. */
export async function adminBrowser(browser: Browser): Promise<Device & { email: string; id: number }> {
  const email = uniqueEmail("admin");
  const out = execFileSync("node", ["scripts/create-admin.mjs", "--email", email, "--name", "Admin Person", "--phone", `+91${uniquePhone()}`], {
    env: { ...process.env, ...E2E_ENV },
  }).toString();
  const d = await device(browser, UA.laptopChrome, "10.99.9.9");
  const link = new URL(/(http\S+\/set-password\?token=\S+)/.exec(out)![1]);
  await setPasswordVia(d.page, link.pathname + link.search);
  await d.page.waitForSelector("header >> text=Admin");
  await open(d.page, "/admin");
  await expect(d.page.getByText("Set up two-factor authentication")).toBeVisible();
  const secret = await d.page.locator("main code").first().innerText();
  await d.page.fill("#code", totp(secret));
  await d.page.click("main button[type=submit]");
  await expect(d.page.getByRole("heading", { name: /Accounts & protection/ })).toBeVisible();
  const id = (await q<{ id: number }>("SELECT id FROM users WHERE email = $1", [email]))[0].id;
  return { ...d, email, id };
}

/** Admin action from the panel: fill the note in a card and press its button. */
export async function adminAct(admin: Device, tab: string, cardText: string, button: string, note: string, choose?: string) {
  await open(admin.page, `/admin?tab=${tab}`);
  const card = admin.page.locator("article", { hasText: cardText });
  if (choose) await card.locator(`input[value=${choose}]`).check();
  const form = card.locator("form", { has: admin.page.locator(`button:has-text("${button}")`) });
  await form.locator("input[name=note]").fill(note);
  await form.locator(`button:has-text("${button}")`).click();
  // Success shows "✓ …", unless the card leaves the list (e.g. an approved request or resolved lock).
  await Promise.race([
    expect(form.locator("[role=status]")).toContainText("✓", { timeout: 10_000 }),
    card.waitFor({ state: "detached", timeout: 10_000 }),
  ]);
  const error = form.locator("[role=status].text-danger");
  if (await error.count()) throw new Error(`admin action failed: ${await error.innerText()}`);
}

/** Request access through the UI (AC-16) and return the email. */
export async function requestAccess(page: Page, email: string, phoneNumber = uniquePhone()) {
  await open(page, "/request-access");
  await page.fill("#fullName", "Test Person");
  await page.fill("#email", email);
  await page.fill("#phone", phoneNumber);
  await page.fill("#organisation", "DPS School");
  await page.click("main button[type=submit]");
  await page.waitForSelector("#emailOtp");
  const code = otpFrom((await lastEmail(email, "OTP"))?.body);
  await page.fill("#emailOtp", code);
  await page.getByLabel("I'm not a robot").check();
  await page.click("main button[type=submit]");
}

/** Approve via the admin UI and open the set-password link on `on` (first login → bind). */
export async function onboard(admin: Device, on: Device, browserForRequest: Browser, tag: string) {
  const email = uniqueEmail(tag);
  const requester = await device(browserForRequest);
  await requestAccess(requester.page, email);
  await expect(requester.page.getByText("Request sent")).toBeVisible();
  await requester.ctx.close();
  await adminAct(admin, "requests", email, "Approve", "Verified for e2e");
  await setPasswordVia(on.page, linkFrom((await lastEmail(email, "SET_PASSWORD"))?.body));
  await on.page.waitForSelector("header >> text=Log out");
  return email;
}
