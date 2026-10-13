"use server";

import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { getClientIp } from "@/lib/client-ip";
import { db, type UserRow } from "@/lib/db";
import { bindOrLock } from "@/lib/device-binding";
import { checkIp } from "@/lib/ip-intel";
import { burnPasswordCheck, hashPassword, needsRehash, verifyPassword } from "@/lib/password";
import { clearAccountFailures, rateLimitWait, recordFailure } from "@/lib/rate-limit";
import { endCurrentSession } from "@/lib/session";
import { normalizeEmail, parsePhone, validateEmail, validateName, validatePassword } from "@/lib/validation";

function field(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" ? value : "";
}

// Shown for every network refusal (FR-02, NFR-10): says what happened, not how we detected it.
const NETWORK_BLOCKED = "Login is not allowed from this network. Turn off any VPN or proxy and try again.";

/** FR-01/02/03: the network check runs first, before any credentials are read. */
async function networkGate(): Promise<{ ip: string; blocked: boolean }> {
  const ip = await getClientIp();
  const verdict = await checkIp(ip);
  if (verdict.verdict === "BLOCK") {
    audit("IP_BLOCKED", { ip, details: { reason: verdict.reason } });
    return { ip, blocked: true };
  }
  return { ip, blocked: false };
}

// Successful auth hands the device token back so the browser can mirror it in IndexedDB (FR-11).
export type AuthSuccess = { ok: true; deviceToken: string };

// ---------- Sign up ----------

export type SignupState =
  | AuthSuccess
  | { ok: false; locked: true }
  | {
      ok: false;
      errors: {
        name?: string;
        email?: string;
        phone?: string;
        password?: string[];
        confirmPassword?: string;
        form?: string;
      };
      values: { name: string; email: string; dialCode: string; phone: string };
    }
  | undefined;

export async function signup(_prev: SignupState, formData: FormData): Promise<SignupState> {
  const name = field(formData, "name").trim().replace(/\s+/g, " ");
  const email = normalizeEmail(field(formData, "email"));
  const dialCode = field(formData, "dialCode");
  const rawPhone = field(formData, "phone");
  const values = { name, email, dialCode, phone: rawPhone };

  const gate = await networkGate();
  if (gate.blocked) return { ok: false, errors: { form: NETWORK_BLOCKED }, values };

  const password = field(formData, "password");
  const confirmPassword = field(formData, "confirmPassword");
  const errors: Extract<NonNullable<SignupState>, { errors: unknown }>["errors"] = {};

  const nameError = validateName(name);
  if (nameError) errors.name = nameError;

  const emailError = validateEmail(email);
  if (emailError) errors.email = emailError;

  const parsedPhone = parsePhone(dialCode, rawPhone);
  if (parsedPhone.error) errors.phone = parsedPhone.error;

  const passwordErrors = validatePassword(password);
  if (passwordErrors.length) errors.password = passwordErrors;
  else if (password !== confirmPassword) errors.confirmPassword = "Passwords don't match.";

  if (Object.keys(errors).length || !parsedPhone.phone) return { ok: false, errors, values };
  const phone = parsedPhone.phone;

  const existing = db
    .prepare("SELECT email, phone FROM users WHERE email = ? OR phone = ?")
    .all(email, phone) as Pick<UserRow, "email" | "phone">[];
  if (existing.some((u) => u.email === email)) errors.email = "An account with this email already exists.";
  if (existing.some((u) => u.phone === phone)) errors.phone = "An account with this phone number already exists.";
  if (Object.keys(errors).length) return { ok: false, errors, values };

  const passwordHash = await hashPassword(password);

  let userId: number;
  try {
    const result = db
      .prepare("INSERT INTO users (name, email, phone, password_hash, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(name, email, phone, passwordHash, Date.now());
    userId = Number(result.lastInsertRowid);
  } catch (err) {
    // Another signup with the same email/phone may have landed between the check and the insert.
    if (err instanceof Error && "code" in err && err.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return { ok: false, errors: { form: "That email or phone number is already registered." }, values };
    }
    throw err;
  }
  audit("SIGNUP", { userId, ip: gate.ip });

  // Signing up is the account's first login, so this browser becomes its device.
  const bound = await bindOrLock(
    { id: userId, email, name },
    gate.ip,
    field(formData, "deviceToken"),
    field(formData, "fingerprint"),
  );
  if (!bound.ok) return { ok: false, locked: true };
  audit("LOGIN_OK", { userId, ip: gate.ip });
  return bound;
}

// ---------- Log in ----------

export type LoginMethod = "email" | "phone";
type LoginValues = { method: LoginMethod; email: string; dialCode: string; phone: string };

export type LoginState =
  | AuthSuccess
  | { ok: false; locked: true }
  | { ok: false; error: string; values: LoginValues }
  | undefined;

export async function login(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const method: LoginMethod = field(formData, "method") === "phone" ? "phone" : "email";
  const email = normalizeEmail(field(formData, "email"));
  const dialCode = field(formData, "dialCode");
  const rawPhone = field(formData, "phone");
  const values = { method, email, dialCode, phone: rawPhone };
  const fail = (error: string): LoginState => ({ ok: false, error, values });

  // Step 1–2: network check before credentials.
  const gate = await networkGate();
  if (gate.blocked) return fail(NETWORK_BLOCKED);
  const { ip } = gate;

  let user: UserRow | undefined;
  if (method === "email") {
    const emailError = validateEmail(email);
    if (emailError) return fail(emailError);
    user = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as UserRow | undefined;
  } else {
    const parsed = parsePhone(dialCode, rawPhone);
    if (parsed.error) return fail(parsed.error);
    user = db.prepare("SELECT * FROM users WHERE phone = ?").get(parsed.phone) as UserRow | undefined;
  }

  // Step 3: rate limit (FR-50).
  const wait = rateLimitWait(ip, user?.id ?? null);
  if (wait > 0) {
    audit("RATE_LIMITED", { userId: user?.id, ip });
    return fail(`Too many failed attempts. Try again in ${wait} minute${wait === 1 ? "" : "s"}.`);
  }

  const password = field(formData, "password");
  if (!password) return fail("Enter your password.");

  // Step 4: password check. A wrong password never locks (FR-21).
  const ok = user ? await verifyPassword(password, user.password_hash) : false;
  if (!user) await burnPasswordCheck(password);
  if (!user || !ok) {
    recordFailure(ip, user?.id ?? null);
    audit("LOGIN_FAIL", { userId: user?.id, ip, details: { method } });
    return fail(`Incorrect ${method === "email" ? "email" : "phone number"} or password.`);
  }

  // Step 5: locked or banned accounts are refused from every device (FR-24).
  if (user.status === "LOCKED" || user.status === "BANNED") {
    audit("LOCKED_LOGIN_ATTEMPT", { userId: user.id, ip, details: { status: user.status } });
    return { ok: false, locked: true };
  }

  // Steps 6–11: bind, match or lock.
  const bound = await bindOrLock(user, ip, field(formData, "deviceToken"), field(formData, "fingerprint"));
  if (!bound.ok) return { ok: false, locked: true };

  clearAccountFailures(user.id);
  if (needsRehash(user.password_hash)) {
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(await hashPassword(password), user.id);
  }
  audit("LOGIN_OK", { userId: user.id, ip });
  return bound;
}

// ---------- Log out ----------

export async function logout() {
  const ip = await getClientIp();
  await endCurrentSession("LOGOUT");
  audit("LOGOUT", { ip });
  redirect("/");
}

// Clears the "your session ended" notice on a device that was logged out by the system.
export async function dismissEndedNotice() {
  await endCurrentSession();
}

// ---------- Unlock request (FR-34) ----------

export type UnlockRequestState = { done: true } | { done: false; error: string } | undefined;

export async function requestUnlock(_prev: UnlockRequestState, formData: FormData): Promise<UnlockRequestState> {
  const ip = await getClientIp();
  const email = normalizeEmail(field(formData, "email"));
  const message = field(formData, "message").trim().slice(0, 1000);

  const emailError = validateEmail(email);
  if (emailError) return { done: false, error: emailError };
  if (message.length < 10) return { done: false, error: "Tell us a little more (at least 10 characters)." };
  if (rateLimitWait(ip, null) > 0) return { done: false, error: "Too many requests. Try again later." };
  recordFailure(ip, null); // counts toward the per-IP limit so the form can't be spammed

  const user = db.prepare("SELECT id, status FROM users WHERE email = ?").get(email) as
    | { id: number; status: string }
    | undefined;
  if (user?.status === "LOCKED") {
    db.prepare("INSERT INTO unlock_requests (user_id, message, created_at) VALUES (?, ?, ?)").run(
      user.id,
      message,
      Date.now(),
    );
    audit("UNLOCK_REQUEST", { userId: user.id, ip });
  }
  // Same answer either way, so the form can't be used to discover which accounts are locked.
  return { done: true };
}
