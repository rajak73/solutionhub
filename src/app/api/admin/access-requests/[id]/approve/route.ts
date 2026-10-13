import { adminRequest, idParam, json, readBody, route, str } from "@/lib/api";
import { approveAccessRequest } from "@/lib/provisioning";

/** POST /admin/access-requests/{id}/approve (FR-65): creates the account, emails the set-password link. */
export const POST = route(async (req, ctx: RouteContext<"/api/admin/access-requests/[id]/approve">) => {
  const { admin, ip } = await adminRequest(req);
  const body = await readBody(req);
  return json(await approveAccessRequest(await idParam(ctx), admin.uid, str(body, "note"), ip), 201);
});
