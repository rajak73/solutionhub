import { adminRequest, idParam, json, readBody, route, str } from "@/lib/api";
import { resolveLock, type Resolution } from "@/lib/admin-service";

/** POST /admin/locks/{id}/resolve (FR-31/32): { action: UNLOCK | UNLOCK_RESET | KEEP | BAN, note }. */
export const POST = route(async (req, ctx: RouteContext<"/api/admin/locks/[id]/resolve">) => {
  const { admin, ip } = await adminRequest(req);
  const body = await readBody(req);
  return json(await resolveLock(await idParam(ctx), str(body, "action", 20) as Resolution, str(body, "note"), admin.uid, ip));
});
