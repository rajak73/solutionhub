import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";

const DEVICE_COOKIE = "device";
const DEVICE_TTL_S = 400 * 24 * 60 * 60; // FR-11: 400 days (browser maximum)

export function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

/** A new random 256-bit device token. */
export function newDeviceToken() {
  return randomBytes(32).toString("base64url");
}

/**
 * The token this browser presents: the HttpOnly cookie, or the IndexedDB copy the
 * login form sends along when the cookie was lost (FR-11/12).
 */
export async function presentedDeviceToken(fromForm: string): Promise<string | null> {
  const cookie = (await cookies()).get(DEVICE_COOKIE)?.value;
  if (cookie) return cookie;
  return /^[A-Za-z0-9_-]{43}$/.test(fromForm) ? fromForm : null;
}

export async function setDeviceCookie(token: string) {
  (await cookies()).set(DEVICE_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: DEVICE_TTL_S,
  });
}

/** The client sends a SHA-256 hex of its signals; store a hash of that, never the raw signals. */
export function fingerprintHash(clientValue: string) {
  return /^[a-f0-9]{64}$/.test(clientValue) ? sha256(clientValue) : sha256("missing-fingerprint");
}
