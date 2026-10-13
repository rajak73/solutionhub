import "server-only";
import type pg from "pg";
import { audit } from "./audit";
import { verifyCaptcha } from "./captcha";
import { config } from "./config";
import { isUniqueViolation, one, pool, tx, type UserRow } from "./db";
import { bindOrLock, type DeviceContext } from "./device-binding";
import { sendEmail, sendSms } from "./mailer";
import { issueOtp, verifyOtp } from "./otp";
import { checkPasswordPolicy, hashPassword } from "./password";
import { ServiceError } from "./errors";
import { hit } from "./rate-limit";
import { broadcastRevoked, revokeUserSessions, type CookieSpec } from "./session";
import { SITE_NAME } from "./site";
import { randomToken, sha256 } from "./tokens";
import { normalizeEmail, parsePhone, validateEmail, validateName, validateUsername } from "./validation";

export { ServiceError };

const HOUR = 60 * 60 * 1000;

export const REQUEST_PENDING = "A request is already pending for this email or mobile number. We'll email you once it's reviewed.";
// FR-63: same answer for new requests and for emails that already have an account.
export const REQUEST_RECEIVED =
  "Thanks! Your request is in. We'll email you once an admin reviews it. Already have an account? Use Log in or Forgot password.";

// ---------- access requests (FR-61..63) ----------

type ContactInput = { email: string; dialCode: string; phone: string };

function parseContact(input: ContactInput) {
  const email = normalizeEmail(input.email);
  const fields: Record<string, string> = {};
  const emailError = validateEmail(email);
  if (emailError) fields.email = emailError;
  const parsed = parsePhone(input.dialCode || "+91", input.phone);
  if (parsed.error) fields.phone = parsed.error;
  if (Object.keys(fields).length) throw new ServiceError(400, "VALIDATION", "Please fix the highlighted fields.", fields);
  return { email, phone: parsed.phone! };
}

async function pendingExists(email: string, phone: string) {
  return !!(await one(
    "SELECT 1 FROM access_requests WHERE status = 'PENDING' AND (email = $1 OR phone = $2) LIMIT 1",
    [email, phone],
  ));
}

/** POST /access-requests/otp: sends the 6-digit email code (and SMS code if enabled). */
export async function sendAccessOtp(input: ContactInput, ip: string) {
  const { email, phone } = parseContact(input);
  if ((await hit(`otp:ip:${ip}`, HOUR)) > config.rl.otpPerIpHour) {
    throw new ServiceError(429, "RATE_LIMITED", "Too many codes requested. Try again in an hour.");
  }
  if ((await hit(`otp:target:${email}`, HOUR)) > config.rl.otpPerTargetHour) {
    throw new ServiceError(429, "RATE_LIMITED", "Too many codes sent to this email. Try again in an hour.");
  }
  if (await pendingExists(email, phone)) throw new ServiceError(409, "REQUEST_PENDING", REQUEST_PENDING);

  const code = await issueOtp(email, "EMAIL", "ACCESS_REQUEST");
  await sendEmail(
    email,
    `${code} is your ${SITE_NAME} verification code`,
    `Your verification code is ${code}.\n\nIt expires in ${config.otpTtlMs / 60000} minutes. If you didn't ask for it, ignore this email.`,
    "OTP",
  );
  if (config.mobileOtpEnabled) {
    const sms = await issueOtp(phone, "SMS", "ACCESS_REQUEST");
    await sendSms(phone, `${sms} is your ${SITE_NAME} verification code.`);
  }
  await audit("OTP_SENT", { ip, details: { purpose: "ACCESS_REQUEST", sms: config.mobileOtpEnabled } });
  return { sent: true, mobileOtp: config.mobileOtpEnabled };
}

const OTP_MESSAGES = {
  INVALID: "That code isn't right. Check the email and try again.",
  EXPIRED: "That code has expired. Request a new one.",
  TOO_MANY_ATTEMPTS: "Too many wrong codes. Request a new one.",
  MISSING: "Request a verification code first.",
} as const;

/** POST /access-requests: saves a PENDING request after the email OTP checks out. */
export async function submitAccessRequest(
  input: ContactInput & {
    fullName: string;
    organisation: string;
    reason: string;
    emailOtp: string;
    phoneOtp: string;
    captchaToken: string;
  },
  ip: string,
) {
  if (!(await verifyCaptcha(input.captchaToken, ip))) {
    await audit("CAPTCHA_FAILED", { ip, details: { endpoint: "access-request" } });
    throw new ServiceError(400, "CAPTCHA_FAILED", "Please complete the CAPTCHA.");
  }
  if ((await hit(`access-req:ip:${ip}`, HOUR)) > config.rl.accessRequestPerIpHour) {
    throw new ServiceError(429, "RATE_LIMITED", "Too many requests from this network. Try again in an hour.");
  }

  const fullName = input.fullName.replace(/\s+/g, " ").trim();
  const nameError = validateName(fullName);
  const { email, phone } = parseContact(input);
  if (nameError) throw new ServiceError(400, "VALIDATION", "Please fix the highlighted fields.", { fullName: nameError });

  const emailCheck = await verifyOtp(email, "ACCESS_REQUEST", input.emailOtp);
  if (emailCheck !== "OK") {
    await audit("OTP_FAILED", { ip, details: { result: emailCheck } });
    throw new ServiceError(400, `OTP_${emailCheck}`, OTP_MESSAGES[emailCheck], { emailOtp: OTP_MESSAGES[emailCheck] });
  }
  let phoneVerified = false;
  if (config.mobileOtpEnabled) {
    const smsCheck = await verifyOtp(phone, "ACCESS_REQUEST", input.phoneOtp);
    if (smsCheck !== "OK") throw new ServiceError(400, `OTP_${smsCheck}`, OTP_MESSAGES[smsCheck], { phoneOtp: OTP_MESSAGES[smsCheck] });
    phoneVerified = true;
  }

  // FR-63: an existing account gets the same answer as a new request; the owner gets a pointer by email.
  const existing = await one<{ email: string }>("SELECT email FROM users WHERE email = $1 OR phone = $2 LIMIT 1", [email, phone]);
  if (existing) {
    await sendEmail(
      email,
      `About your ${SITE_NAME} access request`,
      `Someone (hopefully you) asked for access to ${SITE_NAME} with this email or mobile number, but an account already exists.\n\nUse Log in, or Forgot password if you can't remember it: ${config.appUrl}/login`,
      "NOTICE",
    );
    return { status: "RECEIVED" as const, message: REQUEST_RECEIVED };
  }

  try {
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO access_requests (full_name, email, phone, organisation, reason, email_verified_at, phone_verified_at, ip)
       VALUES ($1, $2, $3, $4, $5, now(), $6, $7) RETURNING id`,
      [fullName, email, phone, input.organisation.slice(0, 200), input.reason.slice(0, 1000), phoneVerified ? new Date() : null, ip],
    );
    await audit("ACCESS_REQUEST_SUBMITTED", { ip, details: { requestId: rows[0].id } });
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError(409, "REQUEST_PENDING", REQUEST_PENDING);
    throw err;
  }
  return { status: "PENDING" as const, message: REQUEST_RECEIVED };
}

// ---------- set-password / reset tokens (FR-67, FR-69) ----------

type Purpose = "SET" | "RESET";

async function issuePasswordToken(client: pg.PoolClient | pg.Pool, userId: number, purpose: Purpose, createdBy: number | null) {
  // A new link invalidates every earlier one of the same kind (FR-67 resend).
  await client.query(
    "UPDATE password_tokens SET expires_at = LEAST(expires_at, now()) WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL",
    [userId, purpose],
  );
  const token = randomToken();
  const ttl = purpose === "SET" ? config.setPasswordTtlMs : config.resetPasswordTtlMs;
  await client.query(
    `INSERT INTO password_tokens (user_id, token_hash, purpose, expires_at, created_by)
     VALUES ($1, $2, $3, now() + $4 * interval '1 millisecond', $5)`,
    [userId, sha256(token), purpose, ttl, createdBy],
  );
  return token;
}

async function emailSetupLink(user: { email: string; full_name: string }, token: string) {
  const hours = config.setPasswordTtlMs / HOUR;
  await sendEmail(
    user.email,
    `Set your ${SITE_NAME} password`,
    [
      `Hi ${user.full_name},`,
      "",
      `Your ${SITE_NAME} account is ready. Set your password here (the link works once and expires in ${hours} hours):`,
      `${config.appUrl}/set-password?token=${token}`,
      "",
      "Important: the browser you use to set your password becomes your only device. " +
        "Open the link in the browser you'll keep using, not a private window.",
    ].join("\n"),
    "SET_PASSWORD",
  );
}

export type TokenState = "VALID" | "EXPIRED" | "USED" | "INVALID";

export async function passwordTokenStatus(token: string, purpose: Purpose): Promise<{ state: TokenState; email?: string }> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return { state: "INVALID" };
  const row = await one<{ used: boolean; expired: boolean; email: string }>(
    `SELECT t.used_at IS NOT NULL AS used, t.expires_at <= now() AS expired, u.email
       FROM password_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = $1 AND t.purpose = $2`,
    [sha256(token), purpose],
  );
  if (!row) return { state: "INVALID" };
  if (row.used) return { state: "USED" };
  if (row.expired) return { state: "EXPIRED" };
  return { state: "VALID", email: row.email };
}

const TOKEN_ERRORS: Record<Exclude<TokenState, "VALID">, string> = {
  EXPIRED: "This link has expired. Ask an admin to send a new one.",
  USED: "This link has already been used.",
  INVALID: "This link isn't valid.",
};

/** Locks the token row, checks it, and returns its user. */
async function claimToken(client: pg.PoolClient, token: string, purpose: Purpose) {
  const row = (
    await client.query<UserRow & { token_id: number; used: boolean; expired: boolean }>(
      `SELECT u.*, t.id AS token_id, t.used_at IS NOT NULL AS used, t.expires_at <= now() AS expired
         FROM password_tokens t JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = $1 AND t.purpose = $2 FOR UPDATE OF t, u`,
      [sha256(token), purpose],
    )
  ).rows[0];
  const state: TokenState = !row ? "INVALID" : row.used ? "USED" : row.expired ? "EXPIRED" : "VALID";
  if (state !== "VALID") {
    const msg = purpose === "RESET" && state === "EXPIRED" ? "This reset link has expired. Request a new one." : TOKEN_ERRORS[state];
    throw new ServiceError(410, `TOKEN_${state}`, msg);
  }
  return row!;
}

/** POST /auth/set-password (FR-68): sets the password, binds this browser, logs in. */
export async function setPassword(
  token: string,
  password: string,
  ctx: DeviceContext,
): Promise<{ ok: true; deviceToken: string; cookies: CookieSpec[] } | { ok: false; reason: "LOCKED" | "BANNED"; userId: number }> {
  const status = await passwordTokenStatus(token, "SET");
  if (status.state !== "VALID") throw new ServiceError(410, `TOKEN_${status.state}`, TOKEN_ERRORS[status.state]);
  const policy = await checkPasswordPolicy(password, { email: status.email });
  if (policy.length) throw new ServiceError(400, "WEAK_PASSWORD", policy[0], { password: policy });
  const hash = await hashPassword(password);

  const user = await tx(async (client) => {
    const u = await claimToken(client, token, "SET");
    if (u.status !== "ACTIVE") throw new ServiceError(423, "ACCOUNT_LOCKED", "Account locked. Contact support.");
    await client.query("UPDATE users SET password_hash = $2, must_set_password = FALSE WHERE id = $1", [u.id, hash]);
    await client.query("UPDATE password_tokens SET used_at = now() WHERE id = $1", [u.token_id]);
    await audit("PASSWORD_SET", { userId: u.id, ip: ctx.ip, client });
    return u;
  });

  const bound = await bindOrLock(user, ctx);
  if (!bound.ok) return { ...bound, userId: user.id };
  await audit("LOGIN_OK", { userId: user.id, ip: ctx.ip, details: { via: "set-password" } });
  // §10 mitigation for a forwarded link: tell the owner which device is now registered.
  await sendEmail(
    user.email,
    `Your ${SITE_NAME} account is active on this device`,
    `Hi ${user.full_name},\n\nYour password was set and your account is now registered to: ${ctx.userAgent.slice(0, 200)}.\n\nIf this wasn't you, contact support right away so an admin can reset the device.`,
    "NOTICE",
  );
  return { ok: true, deviceToken: bound.deviceToken, cookies: bound.cookies };
}

/** POST /auth/forgot-password (FR-69): always the same response. */
export async function forgotPassword(emailRaw: string, ip: string) {
  if ((await hit(`forgot:ip:${ip}`, HOUR)) > config.rl.forgotPerIpHour) {
    throw new ServiceError(429, "RATE_LIMITED", "Too many requests. Try again in an hour.");
  }
  const email = normalizeEmail(emailRaw);
  if (validateEmail(email)) throw new ServiceError(400, "VALIDATION", "Enter a valid email address.", { email: "Enter a valid email address." });

  const user = await one<UserRow>("SELECT * FROM users WHERE email = $1", [email]);
  if (user && user.status === "ACTIVE" && !user.must_set_password) {
    const token = await issuePasswordToken(pool, user.id, "RESET", null);
    await sendEmail(
      email,
      `Reset your ${SITE_NAME} password`,
      [
        `Hi ${user.full_name},`,
        "",
        `Reset your password here (works once, expires in ${config.resetPasswordTtlMs / 60000} minutes):`,
        `${config.appUrl}/reset-password?token=${token}`,
        "",
        "Resetting your password doesn't change your registered device. Logging in from any other browser will still lock your account.",
      ].join("\n"),
      "RESET_PASSWORD",
    );
  } else if (user && user.status !== "ACTIVE") {
    await sendEmail(
      email,
      `About your ${SITE_NAME} password reset`,
      "Your account is locked, so the password can't be reset. Use the unlock request on the website or contact support.",
      "NOTICE",
    );
  }
  await audit("PASSWORD_RESET_REQUESTED", { userId: user?.id, ip, details: { sent: !!user && user.status === "ACTIVE" && !user.must_set_password } });
  return { ok: true };
}

/** POST /auth/reset-password (FR-69): new password only. Never unlocks, never touches the device. */
export async function resetPassword(token: string, password: string, ip: string) {
  const status = await passwordTokenStatus(token, "RESET");
  if (status.state !== "VALID") {
    throw new ServiceError(410, `TOKEN_${status.state}`, status.state === "EXPIRED" ? "This reset link has expired. Request a new one." : TOKEN_ERRORS[status.state]);
  }
  const policy = await checkPasswordPolicy(password, { email: status.email });
  if (policy.length) throw new ServiceError(400, "WEAK_PASSWORD", policy[0], { password: policy });
  const hash = await hashPassword(password);

  const revoked = await tx(async (client) => {
    const u = await claimToken(client, token, "RESET");
    if (u.status !== "ACTIVE") {
      throw new ServiceError(423, "ACCOUNT_LOCKED", "Your account is locked, so the password can't be reset. Contact support.");
    }
    await client.query("UPDATE users SET password_hash = $2 WHERE id = $1", [u.id, hash]);
    await client.query("UPDATE password_tokens SET used_at = now() WHERE id = $1", [u.token_id]);
    const ids = await revokeUserSessions(client, u.id, "PASSWORD_RESET");
    await audit("PASSWORD_RESET", { userId: u.id, ip, client, details: { sessionsEnded: ids.length } });
    return ids;
  });
  await broadcastRevoked(revoked, "PASSWORD_RESET");
  return { ok: true };
}

// ---------- admin provisioning (FR-64..67) ----------

async function adminAudit(client: pg.PoolClient, adminId: number, ip: string, userId: number | null, details: Record<string, unknown>) {
  await audit("ADMIN_ACTION", { userId, actorId: adminId, ip, client, details });
}

function requireNote(note: string) {
  const n = note.trim();
  if (n.length < 3) throw new ServiceError(400, "NOTE_REQUIRED", "Add a short reason note (FR-32).");
  return n.slice(0, 500);
}

async function insertUser(
  client: pg.PoolClient,
  u: { fullName: string; email: string; phone: string; username: string | null },
  adminId: number,
) {
  try {
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO users (full_name, email, phone, username, must_set_password, created_by)
       VALUES ($1, $2, $3, $4, TRUE, $5) RETURNING id`,
      [u.fullName, u.email, u.phone, u.username, adminId],
    );
    return rows[0].id;
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError(409, "ACCOUNT_EXISTS", "An account with this email, mobile or username already exists.");
    throw err;
  }
}

/** FR-65: approve → account (ACTIVE, no password, no device) + set-password email. */
export async function approveAccessRequest(requestId: number, adminId: number, noteRaw: string, ip: string) {
  const note = requireNote(noteRaw);
  const { user, token } = await tx(async (client) => {
    const r = (
      await client.query<{ id: number; full_name: string; email: string; phone: string; status: string }>(
        "SELECT id, full_name, email, phone, status FROM access_requests WHERE id = $1 FOR UPDATE",
        [requestId],
      )
    ).rows[0];
    if (!r) throw new ServiceError(404, "NOT_FOUND", "Request not found.");
    if (r.status !== "PENDING") throw new ServiceError(409, "ALREADY_REVIEWED", "This request was already reviewed.");
    const userId = await insertUser(client, { fullName: r.full_name, email: r.email, phone: r.phone, username: null }, adminId);
    await client.query(
      "UPDATE access_requests SET status = 'APPROVED', reviewed_by = $2, reviewed_at = now(), note = $3, user_id = $4 WHERE id = $1",
      [r.id, adminId, note, userId],
    );
    const token = await issuePasswordToken(client, userId, "SET", adminId);
    await audit("ACCESS_REQUEST_APPROVED", { userId, actorId: adminId, ip, client, details: { requestId: r.id, note } });
    await audit("ACCOUNT_CREATED", { userId, actorId: adminId, ip, client, details: { via: "access-request" } });
    await audit("SETUP_LINK_SENT", { userId, actorId: adminId, ip, client });
    await adminAudit(client, adminId, ip, userId, { action: "APPROVE_REQUEST", requestId: r.id, note });
    return { user: { id: userId, email: r.email, full_name: r.full_name }, token };
  });
  await emailSetupLink(user, token);
  return { userId: user.id, email: user.email };
}

export async function rejectAccessRequest(requestId: number, adminId: number, noteRaw: string, ip: string, notify = true) {
  const note = requireNote(noteRaw);
  const r = await tx(async (client) => {
    const r = (
      await client.query<{ id: number; email: string; full_name: string; status: string }>(
        "SELECT id, email, full_name, status FROM access_requests WHERE id = $1 FOR UPDATE",
        [requestId],
      )
    ).rows[0];
    if (!r) throw new ServiceError(404, "NOT_FOUND", "Request not found.");
    if (r.status !== "PENDING") throw new ServiceError(409, "ALREADY_REVIEWED", "This request was already reviewed.");
    await client.query(
      "UPDATE access_requests SET status = 'REJECTED', reviewed_by = $2, reviewed_at = now(), note = $3 WHERE id = $1",
      [r.id, adminId, note],
    );
    await audit("ACCESS_REQUEST_REJECTED", { actorId: adminId, ip, client, details: { requestId: r.id, note } });
    await adminAudit(client, adminId, ip, null, { action: "REJECT_REQUEST", requestId: r.id, note });
    return r;
  });
  if (notify) {
    await sendEmail(
      r.email,
      `About your ${SITE_NAME} access request`,
      `Hi ${r.full_name},\n\nThanks for your interest. We're unable to approve your access request at this time.\n\nQuestions? Write to ${config.supportEmail}.`,
      "NOTICE",
    );
  }
  return { ok: true };
}

/** FR-66: admin creates an account directly; same set-password email. */
export async function createAccount(
  input: { fullName: string; email: string; dialCode: string; phone: string; username: string; note: string },
  adminId: number,
  ip: string,
) {
  const note = requireNote(input.note);
  const fullName = input.fullName.replace(/\s+/g, " ").trim();
  const fields: Record<string, string> = {};
  const nameError = validateName(fullName);
  if (nameError) fields.fullName = nameError;
  const username = input.username.trim().toLowerCase() || null;
  const usernameError = validateUsername(username ?? "");
  if (usernameError) fields.username = usernameError;
  let contact: { email: string; phone: string } | null = null;
  try {
    contact = parseContact(input);
  } catch (err) {
    if (err instanceof ServiceError) Object.assign(fields, err.fields);
    else throw err;
  }
  if (Object.keys(fields).length || !contact) throw new ServiceError(400, "VALIDATION", "Please fix the highlighted fields.", fields);

  const { userId, token } = await tx(async (client) => {
    const userId = await insertUser(client, { fullName, ...contact!, username }, adminId);
    // An open request for the same person is now settled.
    await client.query(
      "UPDATE access_requests SET status = 'APPROVED', reviewed_by = $3, reviewed_at = now(), note = $4, user_id = $5 WHERE status = 'PENDING' AND (email = $1 OR phone = $2)",
      [contact!.email, contact!.phone, adminId, `Account created directly: ${note}`, userId],
    );
    const token = await issuePasswordToken(client, userId, "SET", adminId);
    await audit("ACCOUNT_CREATED", { userId, actorId: adminId, ip, client, details: { via: "direct", note } });
    await audit("SETUP_LINK_SENT", { userId, actorId: adminId, ip, client });
    await adminAudit(client, adminId, ip, userId, { action: "CREATE_ACCOUNT", note });
    return { userId, token };
  });
  await emailSetupLink({ email: contact.email, full_name: fullName }, token);
  return { userId, email: contact.email };
}

/** FR-67: resend invalidates the previous link. Only for accounts that haven't set a password yet. */
export async function resendSetupLink(userId: number, adminId: number, noteRaw: string, ip: string) {
  const note = requireNote(noteRaw);
  const { user, token } = await tx(async (client) => {
    const u = (await client.query<UserRow>("SELECT * FROM users WHERE id = $1 FOR UPDATE", [userId])).rows[0];
    if (!u) throw new ServiceError(404, "NOT_FOUND", "User not found.");
    if (!u.must_set_password) {
      throw new ServiceError(409, "ALREADY_SET", "This user already set a password. Use device reset or ask them to use Forgot password.");
    }
    const token = await issuePasswordToken(client, u.id, "SET", adminId);
    await audit("SETUP_LINK_SENT", { userId: u.id, actorId: adminId, ip, client, details: { resend: true } });
    await adminAudit(client, adminId, ip, u.id, { action: "RESEND_SETUP_LINK", note });
    return { user: u, token };
  });
  await emailSetupLink(user, token);
  return { ok: true };
}
