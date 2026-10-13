import { guardPost, json, readBody, route, str } from "@/lib/api";
import { requestUnlock } from "@/lib/admin-service";

/** POST /auth/unlock-request (FR-34). Same answer whether or not the account is locked. */
export const POST = route(async (req) => {
  const { ip, blocked } = await guardPost(req, "unlock-request");
  if (blocked) return blocked;
  const body = await readBody(req);
  await requestUnlock(str(body, "email", 254), str(body, "message", 1000), ip);
  return json({ ok: true, message: "If this account is locked, your request is now with our admins." }, 202);
});
