import { checkOrigin, json, readBody, route, str } from "@/lib/api";
import { getAdminGate } from "@/lib/admin";
import { verifyAdminCode } from "@/lib/admin-service";
import { ipFromHeaders } from "@/lib/client-ip";
import { ServiceError } from "@/lib/errors";

/** POST /admin/2fa/verify { code }: turns 2FA on (first time) or confirms it for this session. */
export const POST = route(async (req) => {
  const csrf = checkOrigin(req);
  if (csrf) return csrf;
  const gate = await getAdminGate();
  if (gate.state !== "needs-setup" && gate.state !== "needs-mfa") {
    throw new ServiceError(409, "NOTHING_TO_VERIFY", "Nothing to verify.");
  }
  const body = await readBody(req);
  return json(await verifyAdminCode(gate.admin, str(body, "code", 10), ipFromHeaders(req.headers)));
});
