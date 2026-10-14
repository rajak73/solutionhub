import { expertRequest, json, route } from "@/lib/api";
import { listActiveTemplates } from "@/lib/tasks/templates";

/** GET /api/task-templates: active templates for the "+ New task" dropdown. Names only, never prompts. */
export const GET = route(async (req) => {
  await expertRequest(req);
  return json({ templates: await listActiveTemplates() });
});
