import { adminRequest, json, route } from "@/lib/api";
import { listAudit } from "@/lib/admin-queries";

/** GET /admin/audit?userId=&event= (FR-51): newest first. */
export const GET = route(async (req) => {
  await adminRequest(req);
  const sp = new URL(req.url).searchParams;
  const userId = Number(sp.get("userId")) || undefined;
  const event = /^[A-Z_0-9]+$/.test(sp.get("event") ?? "") ? sp.get("event")! : undefined;
  return json({ events: await listAudit({ userId, event }) });
});
