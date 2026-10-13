import { adminRequest, idParam, json, readBody, route, str } from "@/lib/api";
import { resendSetupLink } from "@/lib/provisioning";

/** POST /admin/users/{id}/resend-setup (FR-67): new link, the previous one stops working. */
export const POST = route(async (req, ctx: RouteContext<"/api/admin/users/[id]/resend-setup">) => {
  const { admin, ip } = await adminRequest(req);
  const body = await readBody(req);
  return json(await resendSetupLink(await idParam(ctx), admin.uid, str(body, "note"), ip));
});
