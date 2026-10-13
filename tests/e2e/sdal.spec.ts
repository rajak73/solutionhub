import { expect, test, type Browser } from "@playwright/test";
import {
  BASE,
  UA,
  adminAct,
  adminBrowser,
  auditCount,
  closeAllExcept,
  db,
  device,
  deviceCount,
  lastEmail,
  linkFrom,
  login,
  onboard,
  open,
  q,
  requestAccess,
  setPasswordVia,
  uniqueEmail,
  userStatus,
  type Device,
} from "./helpers";

// BRD v1.1 acceptance criteria, end to end in real browsers. Each test is one AC.
test.describe.configure({ mode: "serial" });

let admin: Awaited<ReturnType<typeof adminBrowser>>;
let laptop: Device;
let userA = "";
let browserRef: Browser;

test.beforeAll(async ({ browser }) => {
  browserRef = browser;
  admin = await adminBrowser(browser);
});
test.afterEach(async () => {
  await closeAllExcept([admin, laptop]);
});
test.afterAll(async () => {
  await db.end();
});

test("AC-15: no signup page, no signup route, no social login", async ({ page }) => {
  expect((await page.goto("/signup"))?.status()).toBe(404);
  for (const path of ["/", "/login", "/request-access"]) {
    await open(page, path);
    const text = (await page.locator("body").innerText()).toLowerCase();
    expect(text).not.toMatch(/sign ?up|google|gmail|facebook|continue with/);
  }
  await open(page, "/login");
  await expect(page.locator("main input")).toHaveCount(2); // email/username + password only (FR-60)
});

test("AC-16 / AC-17: request access with a verified email code; repeat says 'already pending'", async ({ browser }) => {
  const d = await device(browser);
  const email = uniqueEmail("ac16");
  await requestAccess(d.page, email);
  await expect(d.page.getByText("Request sent")).toBeVisible();
  expect((await q("SELECT status FROM access_requests WHERE email = $1", [email]))[0]).toEqual({ status: "PENDING" });

  await open(admin.page, "/admin?tab=requests");
  await expect(admin.page.locator("article", { hasText: email })).toBeVisible();

  const again = await device(browser);
  await open(again.page, "/request-access");
  await again.page.fill("#fullName", "Test Person");
  await again.page.fill("#email", email);
  await again.page.fill("#phone", "9123456789");
  await again.page.click("main button[type=submit]");
  await expect(again.page.locator("main [role=alert]")).toContainText("already pending");
});

test("AC-18 / AC-19 / AC-01: approve → set-password email → link logs in and binds this browser", async ({ browser }) => {
  laptop = await device(browser, UA.laptopChrome);
  userA = await onboard(admin, laptop, browser, "ac01");
  const u = (await q<{ password_hash: string; must_set_password: boolean }>("SELECT password_hash, must_set_password FROM users WHERE email = $1", [userA]))[0];
  expect(u.must_set_password).toBe(false);
  expect(u.password_hash.startsWith("$argon2id$")).toBe(true);
  expect(await deviceCount(userA)).toBe(1);
  expect(await auditCount(userA, "BIND")).toBe(1);
  expect(await auditCount(userA, "ACCESS_REQUEST_APPROVED")).toBe(1);

  // the link can't be used again
  const link = linkFrom((await lastEmail(userA, "SET_PASSWORD"))?.body);
  const other = await device(browser);
  await open(other.page, link);
  await expect(other.page.getByText("Link already used")).toBeVisible();
  // FR-11: device token mirrored in IndexedDB
  const idb = await laptop.page.evaluate(
    () =>
      new Promise<string>((res) => {
        const r = indexedDB.open("sdal", 1);
        r.onsuccess = () => {
          const g = r.result.transaction("kv").objectStore("kv").get("deviceToken");
          g.onsuccess = () => res(g.result ?? "");
        };
      }),
  );
  expect(idb).toMatch(/^[A-Za-z0-9_-]{43}$/);
});

test("AC-02: the same browser logs in again; no lock", async () => {
  await laptop.page.click("header >> text=Log out");
  await laptop.page.waitForSelector("header >> text=Log in");
  expect(await login(laptop.page, userA)).toBe("home");
  expect(await userStatus(userA)).toBe("ACTIVE");
});

test("AC-06: 5 wrong passwords from another device: no lock, CAPTCHA appears", async ({ browser }) => {
  const stranger = await device(browser, UA.tablet);
  for (let i = 0; i < 5; i++) expect(await login(stranger.page, userA, `wrong-password-${i}`)).toContain("Incorrect");
  expect(await userStatus(userA)).toBe("ACTIVE");
  await stranger.page.fill("#password", "wrong-password-9");
  await stranger.page.click("main button[type=submit]");
  await expect(stranger.page.getByLabel("I'm not a robot")).toBeVisible();
  await stranger.ctx.close();
});

test("AC-03: correct password from a tablet locks; laptop is sent to the locked page within 5 s", async ({ browser }) => {
  // clear the failures from AC-06 so this login isn't held back by the CAPTCHA step
  await laptop.page.goto("/");
  await laptop.page.waitForSelector("header >> text=Log out");
  await laptop.page.waitForTimeout(1000); // live channel connected
  const tablet = await device(browser, UA.tablet);
  await open(tablet.page, "/login");
  await tablet.page.fill("#email", userA);
  await tablet.page.fill("#password", "purple-Tiger-Lamp-77");
  const t0 = Date.now();
  await tablet.page.click("main button[type=submit]");
  const loginResult = await Promise.race([
    tablet.page.waitForURL((u) => u.pathname === "/locked").then(() => "locked"),
    tablet.page.getByLabel("I'm not a robot").waitFor().then(() => "captcha"),
  ]);
  if (loginResult === "captcha") {
    await tablet.page.getByLabel("I'm not a robot").check();
    await tablet.page.click("main button[type=submit]");
    await tablet.page.waitForURL((u) => u.pathname === "/locked");
  }
  // owner decision: the locked page says what happened (device type and time)
  await expect(tablet.page.getByText("What happened", { exact: true })).toBeVisible();
  await expect(tablet.page.getByText("Safari on iPad")).toBeVisible();
  await laptop.page.waitForURL((u) => u.pathname === "/locked", { timeout: 5000 });
  const seconds = (Date.now() - t0) / 1000;
  expect(seconds).toBeLessThan(5);
  await expect(laptop.page.locator("header").getByText("Log in")).toBeVisible();
  expect(await userStatus(userA)).toBe("LOCKED");
  expect((await lastEmail(userA, "LOCK"))?.subject).toMatch(/locked/);
  const ev = (await q<{ attempt_user_agent: string; bound_user_agent: string }>("SELECT l.* FROM lock_events l JOIN users u ON u.id = l.user_id WHERE u.email = $1", [userA]))[0];
  expect(ev.attempt_user_agent).toContain("iPad");
  expect(ev.bound_user_agent).toContain("Macintosh");
  await tablet.ctx.close();
});

test("AC-07: while locked, the bound device is refused too", async () => {
  expect(await login(laptop.page, userA)).toBe("locked");
});

test("AC-08: admin Unlock → original device works; another device locks again", async ({ browser }) => {
  await adminAct(admin, "locks", userA, "Apply", "Confirmed with the user by phone", "UNLOCK");
  expect(await userStatus(userA)).toBe("ACTIVE");
  expect(await login(laptop.page, userA)).toBe("home");
  const other = await device(browser, UA.androidTablet);
  expect(await login(other.page, userA)).toBe("locked");
  await other.ctx.close();
});

test("AC-09: Unlock + reset → the next valid login from any device binds it", async ({ browser }) => {
  await adminAct(admin, "locks", userA, "Apply", "User replaced their laptop", "UNLOCK_RESET");
  expect(await deviceCount(userA)).toBe(0);
  const newLaptop = await device(browser, UA.laptopChrome);
  expect(await login(newLaptop.page, userA)).toBe("home");
  expect(await deviceCount(userA)).toBe(1);
  expect(await login(laptop.page, userA)).toBe("locked"); // the old laptop is now "another device"
  await adminAct(admin, "locks", userA, "Apply", "Old laptop retired, keep new one", "UNLOCK");
  laptop = newLaptop;
});

test("AC-04: Firefox on the same laptop locks the account", async ({ browser }) => {
  const chrome = await device(browser, UA.laptopChrome, "10.40.0.1");
  const email = await onboard(admin, chrome, browser, "ac04");
  const firefox = await device(browser, UA.laptopFirefox, "10.40.0.1");
  expect(await login(firefox.page, email)).toBe("locked");
  expect(await userStatus(email)).toBe("LOCKED");
});

test("AC-05: an incognito window locks the account", async ({ browser }) => {
  const main = await device(browser, UA.laptopChrome, "10.41.0.1");
  const email = await onboard(admin, main, browser, "ac05");
  const incognito = await device(browser, UA.laptopChrome, "10.41.0.1"); // fresh profile: no cookie, no IndexedDB
  expect(await login(incognito.page, email)).toBe("locked");
});

test("AC-10: a VPN/Tor IP is refused before the password check; no lock", async ({ browser }) => {
  const vpn = await device(browser, UA.laptopChrome, "203.0.113.25");
  const fails = await auditCount(userA, "LOGIN_FAIL");
  expect(await login(vpn.page, userA, "any-password-1")).toBe("blocked");
  await expect(vpn.page.getByRole("heading", { name: /not allowed from this network/ })).toBeVisible();
  expect(await auditCount(userA, "LOGIN_FAIL")).toBe(fails);
  expect(await userStatus(userA)).toBe("ACTIVE");
  expect((await q<{ n: number }>("SELECT count(*)::int n FROM audit_log WHERE event = 'IP_BLOCKED' AND ip = '203.0.113.25'"))[0].n).toBeGreaterThan(0);
});

test("AC-11: an allow-listed IP passes the network check", async ({ browser }) => {
  await open(admin.page, "/admin?tab=ip");
  await admin.page.fill("input[name=cidr]", "203.0.113.25");
  await admin.page.selectOption("select[name=type]", "ALLOW");
  await admin.page.fill("input[name=note]", "Office IP wrongly flagged");
  await admin.page.click("button:has-text('Add rule')");
  await expect(admin.page.getByText("Allowed 203.0.113.25/32")).toBeVisible();
  const vpn = await device(browser, UA.laptopChrome, "203.0.113.25");
  expect(await login(vpn.page, "nobody@example.com", "any-password-1")).toContain("Incorrect");
});

test("AC-12: two simultaneous first logins → exactly one bound device, the other locks", async ({ browser }) => {
  const first = await device(browser);
  const email = await onboard(admin, first, browser, "ac12");
  const id = (await q<{ id: number }>("SELECT id FROM users WHERE email = $1", [email]))[0].id;
  await adminAct(admin, "users", email, "Reset device", "Planned device change");
  expect(await deviceCount(email)).toBe(0);

  const [a, b] = [await device(browser, UA.laptopChrome), await device(browser, UA.tablet)];
  for (const d of [a, b]) {
    await open(d.page, "/login");
    await d.page.fill("#email", email);
    await d.page.fill("#password", "purple-Tiger-Lamp-77");
  }
  await Promise.all([a.page.click("main button[type=submit]"), b.page.click("main button[type=submit]")]);
  await Promise.all([a, b].map((d) => d.page.waitForURL((u) => u.pathname === "/" || u.pathname === "/locked", { timeout: 15_000 })));
  await expect.poll(() => deviceCount(email)).toBe(1);
  const paths = [new URL(a.page.url()).pathname, new URL(b.page.url()).pathname].sort();
  expect(paths).toEqual(["/", "/locked"]);
  expect((await q("SELECT status FROM users WHERE id = $1", [id]))[0]).toEqual({ status: "LOCKED" });
});

test("AC-13: every admin action has an audit row with admin ID, action and note", async () => {
  const rows = await q<{ actor_id: number; details: { action?: string; note?: string } }>(
    "SELECT actor_id, details FROM audit_log WHERE event = 'ADMIN_ACTION' AND actor_id IS NOT NULL",
  );
  expect(rows.length).toBeGreaterThanOrEqual(6);
  for (const r of rows) {
    expect(r.actor_id).toBe(admin.id);
    expect(r.details.action).toBeTruthy();
    expect((r.details.note ?? "").length).toBeGreaterThanOrEqual(3);
  }
});

test("AC-14: IP switches to a VPN mid-session → session ends (no lock) and the user is told why", async () => {
  expect(await login(laptop.page, userA)).toBe("home"); // fresh session on the registered laptop
  await laptop.setIp("198.51.100.44");
  // The first request from the VPN ends the session; the open tab's live channel then reloads the
  // page by itself, which can interrupt this navigation. Either way we check the end state.
  await laptop.page.goto("/").catch(() => {});
  await laptop.page.waitForLoadState("load");
  await expect(laptop.page.locator("header").getByText("Log in")).toBeVisible();
  await expect(laptop.page.getByText("Your network changed")).toBeVisible();
  expect(await userStatus(userA)).toBe("ACTIVE");
  expect(await auditCount(userA, "SESSION_IP_REVOKED")).toBe(1);
  await laptop.setIp("10.30.200.1");
});

test("AC-20: a set-password link older than 24 h shows as expired; nothing changes", async ({ browser }) => {
  const email = uniqueEmail("ac20");
  await open(admin.page, "/admin?tab=create");
  await admin.page.fill("input[name=fullName]", "Late Person");
  await admin.page.fill("input[name=email]", email);
  await admin.page.fill("#phone", "9012345678");
  await admin.page.fill("input[name=note]", "Direct create for e2e");
  await admin.page.click("button:has-text('Create account')");
  await expect(admin.page.getByText(`Account created for ${email}`)).toBeVisible();
  await db.query(
    "UPDATE password_tokens SET expires_at = now() - interval '1 minute' FROM users u WHERE u.id = password_tokens.user_id AND u.email = $1",
    [email],
  );
  const d = await device(browser);
  await open(d.page, linkFrom((await lastEmail(email, "SET_PASSWORD"))?.body));
  await expect(d.page.getByText("Link expired")).toBeVisible();
  await expect(d.page.locator("#password")).toHaveCount(0);
  expect((await q("SELECT must_set_password, password_hash FROM users WHERE email = $1", [email]))[0]).toEqual({
    must_set_password: true,
    password_hash: null,
  });
});

test("AC-21: reset the password from a different device and log in there → the account locks", async ({ browser }) => {
  const home = await device(browser, UA.laptopChrome);
  const email = await onboard(admin, home, browser, "ac21");
  const phone = await device(browser, UA.androidTablet);
  await open(phone.page, "/forgot-password");
  await phone.page.fill("#email", email);
  await phone.page.click("main button[type=submit]");
  await expect(phone.page.getByText("If an account exists")).toBeVisible();
  await setPasswordVia(phone.page, linkFrom((await lastEmail(email, "RESET_PASSWORD"))?.body), "brand-New-Secret-91");
  await expect(phone.page.getByText("Password changed")).toBeVisible();
  expect(await deviceCount(email)).toBe(1); // reset never touches the device
  expect(await login(phone.page, email, "brand-New-Secret-91")).toBe("locked");
  expect(await userStatus(email)).toBe("LOCKED");
});

test("FR-34: the locked page's unlock request reaches the admin's lock card", async () => {
  const email = (await q<{ email: string }>("SELECT u.email FROM users u WHERE u.status = 'LOCKED' ORDER BY u.locked_at DESC LIMIT 1"))[0].email;
  const page = laptop.page;
  await open(page, "/locked");
  await page.fill("#unlock-email", email);
  await page.fill("#unlock-message", "I reset my password on my phone by mistake.");
  await page.click("main button[type=submit]");
  await expect(page.getByText("your request is now with our admins")).toBeVisible();
  await open(admin.page, "/admin?tab=locks");
  await expect(admin.page.locator("article", { hasText: email })).toContainText("reset my password on my phone");
  void browserRef;
  void BASE;
});
