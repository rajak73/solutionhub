import { adminRequest, idParam, json, readBody, route, str } from "@/lib/api";
import { rejectAccessRequest } from "@/lib/provisioning";

/** POST /admin/access-requests/{id}/reject (FR-64): with a note; emails the requester unless notify=false. */
export const POST = route(async (req, ctx: RouteContext<"/api/admin/access-requests/[id]/reject">) => {
  const { admin, ip } = await adminRequest(req);
  const body = await readBody(req);
  return json(await rejectAccessRequest(await idParam(ctx), admin.uid, str(body, "note"), ip, body.notify !== false));
});
