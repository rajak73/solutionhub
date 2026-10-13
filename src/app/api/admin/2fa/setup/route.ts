import { json, route } from "@/lib/api";
import { getAdminGate } from "@/lib/admin";
import { ensureTotpSecret } from "@/lib/admin-service";
import { config } from "@/lib/config";
import { ServiceError } from "@/lib/errors";
import { totpUri } from "@/lib/totp";

/** GET /admin/2fa/setup: the authenticator secret, only while 2FA isn't turned on yet. */
export const GET = route(async () => {
  const gate = await getAdminGate();
  if (gate.state !== "needs-setup") throw new ServiceError(409, "NOT_IN_SETUP", "2FA is already set up, or you're not an admin.");
  const secret = await ensureTotpSecret(gate.admin.uid);
  return json({ secret, uri: totpUri(secret, gate.admin.email, config.admin.issuer) });
});
