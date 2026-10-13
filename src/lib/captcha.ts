import "server-only";
import { config } from "./config";

export const MOCK_CAPTCHA_TOKEN = "mock-captcha-ok";

/** What the browser needs to render the widget (no secrets). */
export function captchaClientConfig() {
  return { provider: config.captcha.provider, siteKey: config.captcha.siteKey };
}
export type CaptchaClientConfig = ReturnType<typeof captchaClientConfig>;

/** Verifies a CAPTCHA token server-side (FR-50, FR-61). */
export async function verifyCaptcha(token: string, ip: string): Promise<boolean> {
  if (!token) return false;
  if (config.captcha.provider === "mock") return token === MOCK_CAPTCHA_TOKEN;

  try {
    const body = new URLSearchParams({ secret: config.captcha.secretKey, response: token, remoteip: ip });
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(5000),
    });
    const data = (await res.json()) as { success: boolean };
    return data.success === true;
  } catch {
    return false; // fail closed
  }
}
