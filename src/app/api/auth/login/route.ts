import { deviceContext, guardPost, json, readBody, route, str } from "@/lib/api";
import { login } from "@/lib/auth-service";

/** POST /auth/login (BRD §8.3). 200 | 401 | 403 IP_BLOCKED | 423 ACCOUNT_LOCKED | 429. */
export const POST = route(async (req) => {
  // Steps 1–2: network check before credentials are read.
  const { ip, blocked } = await guardPost(req, "login");
  if (blocked) return blocked;

  const body = await readBody(req);
  const result = await login({
    identifier: str(body, "email", 254) || str(body, "username", 254),
    password: typeof body.password === "string" ? body.password : "",
    captchaToken: str(body, "captchaToken", 4000),
    ctx: deviceContext(req, body, ip),
  });

  if (result.status === 200) {
    return json({ ok: true, deviceToken: result.deviceToken, bound: result.bound }, 200, { cookies: result.cookies });
  }
  const { status, ...error } = result;
  return json(error, status);
});
