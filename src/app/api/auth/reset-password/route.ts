import { guardPost, json, readBody, route, str } from "@/lib/api";
import { resetPassword } from "@/lib/provisioning";

/** POST /auth/reset-password (FR-69): body { token, password }. Never unlocks or changes the device. */
export const POST = route(async (req) => {
  const { ip, blocked } = await guardPost(req, "reset-password");
  if (blocked) return blocked;
  const body = await readBody(req);
  await resetPassword(str(body, "token", 100), typeof body.password === "string" ? body.password : "", ip);
  return json({ ok: true, message: "Password changed. Log in from your registered browser." });
});
