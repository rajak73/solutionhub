import { adminRequest, json, route } from "@/lib/api";
import { aiUsage } from "@/lib/tasks/admin-ai";

/** GET /admin/ai-usage?days=30 (FR-89): spend and tokens by expert, model and day; failed calls. */
export const GET = route(async (req) => {
  await adminRequest(req);
  return json(await aiUsage(Number(new URL(req.url).searchParams.get("days")) || 30));
});
