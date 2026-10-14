import "server-only";
import type pg from "pg";
import { audit } from "../audit";
import { config } from "../config";
import { one, pool, query, tx } from "../db";
import { ServiceError } from "../errors";

// ---------- placeholders (FR-82) ----------

export const GENERATION_PLACEHOLDERS = ["task_id", "expert_name", "date", "template_name"] as const;
export const REVIEW_PLACEHOLDERS = ["task_id", "expert_name", "date", "template_name"] as const;
const PLACEHOLDER_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;

export function placeholdersIn(text: string) {
  return [...new Set([...text.matchAll(PLACEHOLDER_RE)].map((m) => m[1]))];
}

/** Fills {{name}} placeholders. Unknown names are rejected when a template is saved, so none reach here. */
export function renderTemplate(text: string, values: Record<string, string>) {
  return text.replace(PLACEHOLDER_RE, (whole, name: string) => (name in values ? values[name] : whole));
}

// ---------- validation ----------

export const TASK_ID_RE = /^[A-Za-z0-9_-]{3,64}$/;
const MODEL_RE = /^[a-z0-9][a-z0-9._:-]{1,99}$/;

export type TemplateInput = {
  name: string;
  taskType: string;
  systemPrompt: string;
  userPromptTemplate: string;
  generationModel: string;
  effort: string;
  maxOutputTokens: number;
  reviewModel: string;
  reviewPrompt: string;
  isActive: boolean;
};

export function validateTemplate(t: TemplateInput) {
  const fields: Record<string, string> = {};
  if (t.name.trim().length < 2 || t.name.length > 80) fields.name = "Name: 2–80 characters.";
  if (!/^[a-z0-9_-]{1,40}$/.test(t.taskType)) fields.taskType = "Task type: lowercase letters, digits, - or _.";
  if (!t.systemPrompt.trim()) fields.systemPrompt = "System prompt is required.";
  if (!t.userPromptTemplate.trim()) fields.userPromptTemplate = "User prompt is required.";
  else if (!t.userPromptTemplate.includes("{{task_id}}")) fields.userPromptTemplate = "User prompt must contain {{task_id}}.";
  if (!t.reviewPrompt.trim()) fields.reviewPrompt = "Review prompt is required.";
  if (!MODEL_RE.test(t.generationModel)) fields.generationModel = "Enter a model ID, e.g. claude-opus-5-5.";
  if (!MODEL_RE.test(t.reviewModel)) fields.reviewModel = "Enter a model ID, e.g. claude-sonnet-5-5.";
  if (!["low", "medium", "high"].includes(t.effort)) fields.effort = "Effort: low, medium or high.";
  if (!Number.isInteger(t.maxOutputTokens) || t.maxOutputTokens < 256 || t.maxOutputTokens > 128000) {
    fields.maxOutputTokens = "Max output tokens: 256 to 128,000.";
  }
  for (const [key, text, allowed] of [
    ["systemPrompt", t.systemPrompt, GENERATION_PLACEHOLDERS],
    ["userPromptTemplate", t.userPromptTemplate, GENERATION_PLACEHOLDERS],
    ["reviewPrompt", t.reviewPrompt, REVIEW_PLACEHOLDERS],
  ] as const) {
    const unknown = placeholdersIn(text).filter((p) => !(allowed as readonly string[]).includes(p));
    if (unknown.length && !fields[key]) fields[key] = `Unknown placeholder: {{${unknown[0]}}}. Allowed: ${allowed.map((a) => `{{${a}}}`).join(", ")}.`;
  }
  if (config.ai.mock === false && (t.generationModel.startsWith("mock") || t.reviewModel.startsWith("mock"))) {
    fields.generationModel = "Mock models only work when AI_MOCK=true.";
  }
  if (Object.keys(fields).length) throw new ServiceError(400, "VALIDATION", "Please fix the highlighted fields.", fields);
}

// ---------- storage (versioned, FR-82 / AC-30) ----------

export type TemplateRow = {
  id: number;
  family_id: number;
  version: number;
  name: string;
  task_type: string;
  system_prompt: string;
  user_prompt_template: string;
  generation_model: string;
  effort: "low" | "medium" | "high";
  max_output_tokens: number;
  review_model: string;
  review_prompt: string;
  is_active: boolean;
  is_current: boolean;
  created_by: number | null;
  updated_at: Date;
};

/** What experts may see about a template: never the prompts (FR-82, AC-32). */
export type PublicTemplate = { id: number; name: string; version: number; task_type: string };

export function listActiveTemplates() {
  return query<PublicTemplate>(
    "SELECT id, name, version, task_type FROM prompt_templates WHERE is_current AND is_active ORDER BY name",
  );
}

export function listTemplatesForAdmin() {
  return query<TemplateRow & { creator: string | null; task_count: number; versions: number }>(
    `SELECT t.*, u.email AS creator,
            (SELECT count(*)::int FROM tasks x JOIN prompt_templates v ON v.id = x.template_id WHERE v.family_id = t.family_id) AS task_count,
            (SELECT count(*)::int FROM prompt_templates v WHERE v.family_id = t.family_id) AS versions
       FROM prompt_templates t LEFT JOIN users u ON u.id = t.created_by
      WHERE t.is_current ORDER BY t.name`,
  );
}

export function templateVersions(familyId: number) {
  return query<TemplateRow & { creator: string | null }>(
    `SELECT t.*, u.email AS creator FROM prompt_templates t LEFT JOIN users u ON u.id = t.created_by
      WHERE t.family_id = $1 ORDER BY t.version DESC`,
    [familyId],
  );
}

export function getTemplate(id: number, client: pg.Pool | pg.PoolClient = pool) {
  return one<TemplateRow>("SELECT * FROM prompt_templates WHERE id = $1", [id], client);
}

async function insertVersion(client: pg.PoolClient, t: TemplateInput, adminId: number, familyId?: number, version = 1) {
  const { rows } = await client.query<TemplateRow>(
    `INSERT INTO prompt_templates (family_id, version, name, task_type, system_prompt, user_prompt_template,
        generation_model, effort, max_output_tokens, review_model, review_prompt, is_active, is_current, created_by)
     VALUES (COALESCE($1, nextval('prompt_template_family_seq')), $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, TRUE, $13)
     RETURNING *`,
    [familyId ?? null, version, t.name.trim(), t.taskType, t.systemPrompt, t.userPromptTemplate, t.generationModel,
      t.effort, t.maxOutputTokens, t.reviewModel, t.reviewPrompt, t.isActive, adminId],
  );
  return rows[0];
}

function requireNote(note: string) {
  const n = note.trim();
  if (n.length < 3) throw new ServiceError(400, "NOTE_REQUIRED", "Add a short reason note (FR-32).", { note: "Add a short reason note." });
  return n.slice(0, 500);
}

export async function createTemplate(t: TemplateInput, adminId: number, ip: string, noteRaw: string) {
  validateTemplate(t);
  const note = requireNote(noteRaw);
  return tx(async (client) => {
    const row = await insertVersion(client, t, adminId);
    await audit("TEMPLATE_CHANGED", { actorId: adminId, ip, client, details: { action: "create", templateId: row.id, familyId: row.family_id, version: 1, name: row.name, note } });
    return row;
  });
}

/** Saves a new version; the old one stays (immutable) for the tasks that used it. */
export async function updateTemplate(familyId: number, t: TemplateInput, adminId: number, ip: string, noteRaw: string) {
  validateTemplate(t);
  const note = requireNote(noteRaw);
  return tx(async (client) => {
    const cur = (
      await client.query<TemplateRow>("SELECT * FROM prompt_templates WHERE family_id = $1 AND is_current FOR UPDATE", [familyId])
    ).rows[0];
    if (!cur) throw new ServiceError(404, "NOT_FOUND", "Template not found.");
    const contentSame =
      cur.name === t.name.trim() && cur.task_type === t.taskType && cur.system_prompt === t.systemPrompt &&
      cur.user_prompt_template === t.userPromptTemplate && cur.generation_model === t.generationModel &&
      cur.effort === t.effort && cur.max_output_tokens === t.maxOutputTokens && cur.review_model === t.reviewModel &&
      cur.review_prompt === t.reviewPrompt;
    if (contentSame) {
      // Only the active switch changed: no new version needed.
      await client.query("UPDATE prompt_templates SET is_active = $2, updated_at = now() WHERE id = $1", [cur.id, t.isActive]);
      await audit("TEMPLATE_CHANGED", { actorId: adminId, ip, client, details: { action: t.isActive ? "activate" : "deactivate", templateId: cur.id, familyId, note } });
      return { ...cur, is_active: t.isActive };
    }
    await client.query("UPDATE prompt_templates SET is_current = FALSE WHERE id = $1", [cur.id]);
    const row = await insertVersion(client, t, adminId, familyId, cur.version + 1);
    await audit("TEMPLATE_CHANGED", { actorId: adminId, ip, client, details: { action: "new_version", templateId: row.id, familyId, version: row.version, previous: cur.version, note } });
    return row;
  });
}
