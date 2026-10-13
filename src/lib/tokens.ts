import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/** SHA-256 hex. Every secret token is stored only in this form (rule 10). */
export function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

/** Random 256-bit token, URL-safe (43 chars). */
export function randomToken() {
  return randomBytes(32).toString("base64url");
}

export function isRandomToken(value: string) {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

/** 6-digit numeric code for OTPs. */
export function randomCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function safeEqualHex(a: string, b: string) {
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
