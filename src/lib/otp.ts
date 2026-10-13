import "server-only";
import { config } from "./config";
import { one, pool } from "./db";
import { randomCode, safeEqualHex, sha256 } from "./tokens";

export type OtpChannel = "EMAIL" | "SMS";
export type OtpPurpose = "ACCESS_REQUEST";

/** FR-62: issues a 6-digit code (10-minute expiry). Older unused codes for the same target stop working. */
export async function issueOtp(target: string, channel: OtpChannel, purpose: OtpPurpose): Promise<string> {
  const code = randomCode();
  await pool.query(
    "UPDATE otp_codes SET used_at = now() WHERE target = $1 AND purpose = $2 AND used_at IS NULL",
    [target, purpose],
  );
  await pool.query(
    "INSERT INTO otp_codes (target, channel, purpose, code_hash, expires_at) VALUES ($1, $2, $3, $4, now() + $5 * interval '1 millisecond')",
    [target, channel, purpose, sha256(code), config.otpTtlMs],
  );
  return code;
}

export type OtpResult = "OK" | "INVALID" | "EXPIRED" | "TOO_MANY_ATTEMPTS" | "MISSING";

/** Checks a code: at most 5 attempts per code (FR-62); a correct code is single use. */
export async function verifyOtp(target: string, purpose: OtpPurpose, code: string): Promise<OtpResult> {
  const row = await one<{ id: number; code_hash: string; attempts: number; expired: boolean }>(
    `SELECT id, code_hash, attempts, expires_at < now() AS expired FROM otp_codes
      WHERE target = $1 AND purpose = $2 AND used_at IS NULL ORDER BY created_at DESC LIMIT 1`,
    [target, purpose],
  );
  if (!row) return "MISSING";
  if (row.expired) return "EXPIRED";
  if (row.attempts >= config.otpMaxAttempts) return "TOO_MANY_ATTEMPTS";

  const clean = code.replace(/\s/g, "");
  if (/^\d{6}$/.test(clean) && safeEqualHex(sha256(clean), row.code_hash)) {
    // Single use: only one request can consume it.
    const used = await pool.query("UPDATE otp_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL", [row.id]);
    return used.rowCount === 1 ? "OK" : "INVALID";
  }
  const { rows } = await pool.query<{ attempts: number }>(
    "UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts",
    [row.id],
  );
  return rows[0].attempts >= config.otpMaxAttempts ? "TOO_MANY_ATTEMPTS" : "INVALID";
}
