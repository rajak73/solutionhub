import "server-only";
import { COOKIE, type CookieSpec } from "./session";
import { isRandomToken, randomToken, sha256 } from "./tokens";

const DEVICE_TTL_S = 400 * 24 * 60 * 60; // FR-11: 400 days (browser maximum)

export const newDeviceToken = randomToken;

/**
 * The token this browser presents (FR-12): the HttpOnly cookie, or the IndexedDB copy
 * the client sends when only the cookie was lost (FR-11).
 */
export function presentedDeviceToken(cookieValue: string | undefined, fromBody: unknown): string | null {
  if (cookieValue && isRandomToken(cookieValue)) return cookieValue;
  return typeof fromBody === "string" && isRandomToken(fromBody) ? fromBody : null;
}

/** FR-11: `Secure; HttpOnly; SameSite=Strict`, 400 days. Secure is skipped on plain-http dev. */
export function deviceCookie(token: string): CookieSpec {
  return { name: COOKIE.device, value: token, maxAgeS: DEVICE_TTL_S, sameSite: "strict", httpOnly: true };
}

/** The client sends a SHA-256 hex of its signals; we store a hash of that, never the signals. */
export function fingerprintHash(clientValue: unknown) {
  return typeof clientValue === "string" && /^[a-f0-9]{64}$/.test(clientValue)
    ? sha256(clientValue)
    : sha256("missing-fingerprint");
}
