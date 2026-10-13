import "server-only";
import { audit } from "./audit";
import { verifyCaptcha } from "./captcha";
import { one, type UserRow } from "./db";
import { bindOrLock, type DeviceContext } from "./device-binding";
import { lockInfoFor, type LockInfo } from "./lock-info";
import { burnPasswordCheck, verifyPassword } from "./password";
import { accountKey, clearLoginFailures, loginGate, recordLoginFailure } from "./rate-limit";
import type { CookieSpec } from "./session";

export const ACCOUNT_LOCKED = "Account locked. Contact support.";

export type LoginResult =
  | { status: 200; deviceToken: string; cookies: CookieSpec[]; bound: boolean }
  | { status: 401 | 423 | 429; code: string; error: string; captcha?: boolean; lock?: LockInfo };

/** Login ID is the email; an admin-chosen username also works (FR-70). */
export async function findUserByLogin(identifier: string) {
  const id = identifier.trim().toLowerCase();
  if (!id) return undefined;
  return one<UserRow>("SELECT * FROM users WHERE email = $1 OR username = $1 LIMIT 1", [id]);
}

/**
 * BRD §8.3 steps 3–11. The caller has already run the network check (steps 1–2).
 */
export async function login(input: {
  identifier: string;
  password: string;
  captchaToken: string;
  ctx: DeviceContext;
}): Promise<LoginResult> {
  const { ctx } = input;
  const user = await findUserByLogin(input.identifier);
  // Same counter for a real and an unknown login ID (no account enumeration).
  const account = accountKey(user?.email ?? input.identifier);

  // Step 3: rate limit (FR-50): failures → CAPTCHA → temporary block.
  const gate = await loginGate(ctx.ip, account);
  if (gate.state === "blocked") {
    await audit("RATE_LIMITED", { userId: user?.id, ip: ctx.ip });
    return {
      status: 429,
      code: "RATE_LIMITED",
      error: `Too many failed attempts. Try again in ${gate.minutes} minute${gate.minutes === 1 ? "" : "s"}.`,
    };
  }
  if (gate.state === "captcha" && !(await verifyCaptcha(input.captchaToken, ctx.ip))) {
    if (input.captchaToken) await audit("CAPTCHA_FAILED", { userId: user?.id, ip: ctx.ip });
    return { status: 429, code: "CAPTCHA_REQUIRED", error: "Please confirm you're not a robot.", captcha: true };
  }

  // Step 4: constant-time password check. Wrong → never lock (FR-21).
  // Identical response whether or not the account exists.
  const ok = user ? await verifyPassword(input.password, user.password_hash) : false;
  if (!user) await burnPasswordCheck(input.password);
  if (!user || !ok) {
    await recordLoginFailure(ctx.ip, account);
    await audit("LOGIN_FAIL", { userId: user?.id, ip: ctx.ip });
    const next = await loginGate(ctx.ip, account);
    return {
      status: 401,
      code: "INVALID_CREDENTIALS",
      error: "Incorrect email or password.",
      captcha: next.state !== "ok",
    };
  }

  // Step 5: locked or banned → refused from every device (FR-24).
  if (user.status !== "ACTIVE") {
    await audit("LOCKED_LOGIN_ATTEMPT", { userId: user.id, ip: ctx.ip, details: { status: user.status } });
    return { status: 423, code: "ACCOUNT_LOCKED", error: ACCOUNT_LOCKED, lock: await lockInfoFor(user.id) };
  }

  // Steps 6–11.
  const bound = await bindOrLock(user, ctx);
  if (!bound.ok) return { status: 423, code: "ACCOUNT_LOCKED", error: ACCOUNT_LOCKED, lock: await lockInfoFor(user.id) };

  await clearLoginFailures(account);
  await audit("LOGIN_OK", { userId: user.id, ip: ctx.ip });
  return { status: 200, deviceToken: bound.deviceToken, cookies: bound.cookies, bound: bound.bound };
}
