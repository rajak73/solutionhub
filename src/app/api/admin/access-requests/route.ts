import { adminRequest, json, route } from "@/lib/api";
import { listAccessRequests } from "@/lib/admin-queries";

/** GET /admin/access-requests?status=pending|reviewed (FR-64): newest first. */
export const GET = route(async (req) => {
  await adminRequest(req);
  const status = new URL(req.url).searchParams.get("status") === "reviewed" ? "REVIEWED" : "PENDING";
  return json({ requests: await listAccessRequests(status) });
});
