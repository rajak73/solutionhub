import { adminRequest, json, readBody, route, str } from "@/lib/api";
import { listIpRules } from "@/lib/admin-queries";
import { addIpRule, removeIpRule } from "@/lib/admin-service";
import { ServiceError } from "@/lib/errors";

/** GET/POST/DELETE /admin/ip-rules (FR-35). */
export const GET = route(async (req) => {
  await adminRequest(req);
  return json({ rules: await listIpRules() });
});

export const POST = route(async (req) => {
  const { admin, ip } = await adminRequest(req);
  const body = await readBody(req);
  return json(await addIpRule(str(body, "cidr", 60), str(body, "type", 10), str(body, "note"), admin.uid, ip), 201);
});

export const DELETE = route(async (req) => {
  const { admin, ip } = await adminRequest(req);
  const body = await readBody(req);
  const id = Number(body.id ?? new URL(req.url).searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) throw new ServiceError(400, "BAD_ID", "Invalid id.");
  return json(await removeIpRule(id, str(body, "note"), admin.uid, ip));
});
