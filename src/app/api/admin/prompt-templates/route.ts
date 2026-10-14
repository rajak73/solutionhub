import { adminRequest, json, readBody, route, str } from "@/lib/api";
import { createTemplate, listTemplatesForAdmin, templateVersions, updateTemplate, type TemplateInput } from "@/lib/tasks/templates";

function templateInput(body: Record<string, unknown>): TemplateInput {
  const text = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : "");
  return {
    name: str(body, "name", 80),
    taskType: str(body, "taskType", 40) || "general",
    systemPrompt: text("systemPrompt").slice(0, 50_000),
    userPromptTemplate: text("userPromptTemplate").slice(0, 50_000),
    generationModel: str(body, "generationModel", 100),
    effort: str(body, "effort", 10),
    maxOutputTokens: Number(body.maxOutputTokens),
    reviewModel: str(body, "reviewModel", 100),
    reviewPrompt: text("reviewPrompt").slice(0, 50_000),
    isActive: body.isActive !== false && body.isActive !== "false",
  };
}

/** GET /admin/prompt-templates[?familyId=]: current versions, or one template's version history. */
export const GET = route(async (req) => {
  await adminRequest(req);
  const familyId = Number(new URL(req.url).searchParams.get("familyId"));
  if (familyId) return json({ versions: await templateVersions(familyId) });
  return json({ templates: await listTemplatesForAdmin() });
});

/** POST /admin/prompt-templates: new template (version 1). */
export const POST = route(async (req) => {
  const { admin, ip } = await adminRequest(req);
  const body = await readBody(req);
  return json(await createTemplate(templateInput(body), admin.uid, ip, str(body, "note")), 201);
});

/** PUT /admin/prompt-templates { familyId, ... }: saves a new version (AC-30). */
export const PUT = route(async (req) => {
  const { admin, ip } = await adminRequest(req);
  const body = await readBody(req);
  return json(await updateTemplate(Number(body.familyId), templateInput(body), admin.uid, ip, str(body, "note")));
});
