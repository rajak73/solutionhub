import { guardPost, json, readBody, route, str } from "@/lib/api";
import { forgotPassword } from "@/lib/provisioning";

/** POST /auth/forgot-password (FR-69): always the same generic response. */
export const POST = route(async (req) => {
  const { ip, blocked } = await guardPost(req, "forgot-password");
  if (blocked) return blocked;
  const body = await readBody(req);
  await forgotPassword(str(body, "email", 254), ip);
  return json({ ok: true, message: "If an account exists for that email, we've sent a reset link." });
});
