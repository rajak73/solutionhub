import { deviceContext, guardPost, json, readBody, route, str } from "@/lib/api";
import { ACCOUNT_LOCKED } from "@/lib/auth-service";
import { lockInfoFor } from "@/lib/lock-info";
import { setPassword } from "@/lib/provisioning";

/** POST /auth/set-password (FR-67/68): body { token, password, fingerprint, deviceToken? }. */
export const POST = route(async (req) => {
  const { ip, blocked } = await guardPost(req, "set-password");
  if (blocked) return blocked;
  const body = await readBody(req);
  const result = await setPassword(
    str(body, "token", 100),
    typeof body.password === "string" ? body.password : "",
    deviceContext(req, body, ip),
  );
  if (!result.ok) return json({ code: "ACCOUNT_LOCKED", error: ACCOUNT_LOCKED, lock: await lockInfoFor(result.userId) }, 423);
  return json({ ok: true, deviceToken: result.deviceToken }, 200, { cookies: result.cookies });
});
