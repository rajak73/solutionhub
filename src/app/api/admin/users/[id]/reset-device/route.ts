import { adminRequest, idParam, json, readBody, route, str } from "@/lib/api";
import { resetDevice } from "@/lib/admin-service";

/** POST /admin/users/{id}/reset-device (FR-33): removes the bound device and ends its sessions. */
export const POST = route(async (req, ctx: RouteContext<"/api/admin/users/[id]/reset-device">) => {
  const { admin, ip } = await adminRequest(req);
  const body = await readBody(req);
  return json(await resetDevice(await idParam(ctx), str(body, "note"), admin.uid, ip));
});
