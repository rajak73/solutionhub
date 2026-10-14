# Prompt: Phase 6 — AI-assisted task workspace

Read the updated `BRD-Single-Device-Account-Lock.md` (v1.2). Copy it over the old version in the repo first. Implement **section 7H (FR-80 to FR-92)**, the data model in **8.2a**, the new endpoints in **8.4**, **NFR-13 to NFR-15**, and acceptance criteria **AC-22 to AC-32**. Everything from Phases 1–5 (single-device lock, IP checks, sessions, admin) stays unchanged and must keep passing.

## What to build

1. **Expert dashboard** (after login): "+ New task" button, and a task history list (Task ID, template, status, updated time), newest first, searchable. Only the logged-in expert's own tasks.
2. **New task dialog:** Task ID (3–64 chars, letters/digits/`-`/`_`) and a template dropdown. If the expert already has that Task ID, open the existing record instead of creating a duplicate.
3. **Task page:**
   - Live status and streamed output while Claude generates (SSE; reuse the existing SSE setup).
   - When done: show the output, then a text area asking the expert to paste or write their response.
   - On submit: run the review model and show the review beside the response.
   - Expert notes, copy buttons, Regenerate (keeps earlier versions), Cancel, Retry on failure.
4. **Background jobs:** use a Redis-backed queue (BullMQ) with a separate worker process. No HTTP request waits on a model call. 3 retries with exponential backoff, 10-minute job timeout, `FAILED` state with a readable error. Add the worker to docker-compose and to `npm run dev`.
5. **AI provider layer:**
   - Interface with adapters: Anthropic (generation, and review when configured), one more paid provider slot for review (configurable), and a **mock adapter** used in all tests and CI.
   - Use the official Anthropic SDK. Check the current Anthropic API docs for the correct model IDs and how to set the **effort** level, and use streaming. Do not hard-code model names; they come from the template.
   - API keys only in server env vars (`ANTHROPIC_API_KEY`, `REVIEW_PROVIDER`, `REVIEW_API_KEY`). Never send keys or raw prompts to the browser, never log them.
6. **Admin:**
   - Prompt templates page: create/edit (versioned) system prompt, user prompt with `{{task_id}}` placeholder, generation model, effort, max output tokens, review model, review prompt, active on/off. Tasks keep the template version they used.
   - AI usage page: tokens and estimated cost by expert, model and day; failed calls.
   - Limits: daily task limit per expert (default 20, per-user override) and global monthly budget. Alert admins at 80% (admin panel banner + email); refuse new tasks at 100%. Check limits **before** any AI call. Failed calls don't count toward the daily limit.
7. **Logging:** an `ai_calls` row for every call (model, effort, tokens, cost estimate, latency, status). Add audit events `TASK_CREATED`, `TASK_GENERATED`, `TASK_REVIEWED`, `TEMPLATE_CHANGED`, `LIMIT_CHANGED`.
8. **Security:** every task endpoint checks ownership (return 404 for other experts' tasks). Rate-limit task creation. Paid API tiers only (no training on submitted data); update the privacy page to name the AI providers that receive expert input. A lock or force logout must close open task pages; running jobs still finish and save.

## Seed data

Create one example template ("General task – v1") with placeholder prompts and model fields read from env defaults, so the flow works end to end with the mock adapter. I will write the real prompts later in the admin panel.

## Tests

- Unit: template rendering, limit checks, cost estimate, state transitions, ownership checks.
- Integration (real Postgres + Redis, mock AI adapter): every new endpoint, retries and `FAILED`, cancel, regenerate, budget refusal, SSE events.
- E2E (Playwright): AC-22 to AC-32, including a simulated 2-minute generation that survives a page reload (AC-25), and a check that no API key or system prompt appears in any network response (AC-32).
- All earlier tests (AC-01 to AC-21) must still pass.

## Finish

Update `README.md`, `.env.example`, `DEPLOY.md` (worker service, new env vars) and `docs/sdal-final-report.md` (FR-80 to FR-92, AC-22 to AC-32 status). Run lint, types, all tests and the production build, then commit as one Phase 6 commit (same author settings as before, do not push). Report test counts and anything that needs my decision.

## Open questions (do not block on these)

Use sensible defaults, make each one configurable, and list them in the report:
- Task ID format and whether to validate against a list of known IDs (default: format check only).
- Launch templates and their model/effort (default: the one seed template).
- Review model (default: a cheaper Claude model via the same adapter).
- Daily limit and monthly budget values (defaults: 20 tasks/day, budget from env).
