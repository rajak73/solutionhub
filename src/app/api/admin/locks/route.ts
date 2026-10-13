import { adminRequest, json, route } from "@/lib/api";
import { listLocks, listUnlockRequests } from "@/lib/admin-queries";

/** GET /admin/locks?status=open|resolved (FR-30): newest first, with evidence (FR-25). */
export const GET = route(async (req) => {
  await adminRequest(req);
  const open = new URL(req.url).searchParams.get("status") !== "resolved";
  return json({ locks: await listLocks(open), unlockRequests: open ? await listUnlockRequests() : [] });
});
