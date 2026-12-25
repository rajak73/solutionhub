// Seeds the example prompt template ("General task – v1") if no template exists yet. Idempotent.
// Models and effort come from env defaults (AI_DEFAULT_*), so it works with the mock adapter too.
//   npm run db:seed
import pg from "pg";

try {
  process.loadEnvFile(".env.local");
} catch {}

const env = (k, d) => (process.env[k] ? process.env[k] : d);
const client = new pg.Client({ connectionString: env("DATABASE_URL", "postgres://sdal:sdal@localhost:54329/sdal") });
await client.connect();
try {
  const { rows } = await client.query("SELECT count(*)::int AS n FROM prompt_templates");
  if (rows[0].n > 0) {
    console.log("Templates already exist; nothing to seed.");
  } else {
    await client.query(
      `INSERT INTO prompt_templates (name, task_type, system_prompt, user_prompt_template, generation_model, effort,
         max_output_tokens, review_model, review_prompt)
       VALUES ($1, 'general', $2, $3, $4, $5, $6, $7, $8)`,
      [
        "General task – v1",
        // Placeholder prompts: replace them in Admin → Prompt templates.
        "You are a careful subject-matter assistant helping an expert prepare a task. Write a clear, well-structured draft the expert will review and edit. Show your reasoning step by step and flag anything you are unsure about.",
        "Task ID: {{task_id}}\n\n<task_brief>\n{{task_brief}}\n</task_brief>\n\nPrepare a complete first draft for this task. If the brief is empty or unclear, say what you need before guessing.",
        env("AI_DEFAULT_GENERATION_MODEL", "claude-opus-5-5"),
        env("AI_DEFAULT_EFFORT", "high"),
        Number(env("AI_DEFAULT_MAX_OUTPUT_TOKENS", "64000")),
        env("AI_DEFAULT_REVIEW_MODEL", "claude-sonnet-5-5"),
        "You review an expert's response to a task. Compare it with the AI draft, point out errors, gaps and unclear parts, and suggest concrete improvements. Be specific and brief.",
      ],
    );
    console.log("✓ Seeded template \"General task – v1\".");
  }
} finally {
  await client.end();
}
