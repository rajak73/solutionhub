-- BRD v1.2 §8.2a: AI-assisted task workspace (section 7H).

-- Prompt templates are versioned: every edit inserts a new immutable row with the same family_id
-- and version + 1, so a task keeps exactly the version it used (FR-82, AC-30).
CREATE SEQUENCE prompt_template_family_seq;

CREATE TABLE prompt_templates (
  id                   BIGSERIAL PRIMARY KEY,
  family_id            BIGINT      NOT NULL DEFAULT nextval('prompt_template_family_seq'),
  version              INTEGER     NOT NULL DEFAULT 1,
  name                 TEXT        NOT NULL,
  task_type            TEXT        NOT NULL DEFAULT 'general',
  system_prompt        TEXT        NOT NULL,
  user_prompt_template TEXT        NOT NULL,
  generation_model     TEXT        NOT NULL,
  effort               TEXT        NOT NULL CHECK (effort IN ('low', 'medium', 'high')),
  max_output_tokens    INTEGER     NOT NULL CHECK (max_output_tokens BETWEEN 1 AND 128000),
  review_model         TEXT        NOT NULL,
  review_prompt        TEXT        NOT NULL,
  is_active            BOOLEAN     NOT NULL DEFAULT TRUE,
  is_current           BOOLEAN     NOT NULL DEFAULT TRUE,   -- latest version of its family
  created_by           BIGINT      REFERENCES users(id),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (family_id, version)
);
CREATE UNIQUE INDEX prompt_templates_one_current ON prompt_templates (family_id) WHERE is_current;

-- A stored version never changes; only the is_active / is_current flags may move.
CREATE FUNCTION prompt_templates_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.name, NEW.task_type, NEW.system_prompt, NEW.user_prompt_template, NEW.generation_model, NEW.effort,
      NEW.max_output_tokens, NEW.review_model, NEW.review_prompt, NEW.version, NEW.family_id)
     IS DISTINCT FROM
     (OLD.name, OLD.task_type, OLD.system_prompt, OLD.user_prompt_template, OLD.generation_model, OLD.effort,
      OLD.max_output_tokens, OLD.review_model, OLD.review_prompt, OLD.version, OLD.family_id) THEN
    RAISE EXCEPTION 'prompt template versions are immutable; save a new version instead';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER prompt_templates_no_edit BEFORE UPDATE ON prompt_templates
  FOR EACH ROW EXECUTE FUNCTION prompt_templates_immutable();

CREATE TABLE tasks (
  id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            BIGINT      NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id            TEXT        NOT NULL CHECK (task_id ~ '^[A-Za-z0-9_-]{3,64}$'),
  template_id        BIGINT      NOT NULL REFERENCES prompt_templates(id),
  template_version   INTEGER     NOT NULL,
  status             TEXT        NOT NULL DEFAULT 'QUEUED'
                     CHECK (status IN ('QUEUED', 'GENERATING', 'AWAITING_RESPONSE', 'REVIEWING', 'READY', 'FAILED', 'CANCELLED')),
  generated_output   TEXT,                                   -- latest successful generation
  current_generation INTEGER     NOT NULL DEFAULT 0,
  expert_notes       TEXT        NOT NULL DEFAULT '' CHECK (length(expert_notes) <= 20000),
  error_message      TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- FR-87: one record per expert per Task ID (case-insensitive).
CREATE UNIQUE INDEX tasks_user_task_id ON tasks (user_id, lower(task_id));
CREATE INDEX tasks_user_updated ON tasks (user_id, updated_at DESC);

-- Every generation run is kept (FR-86: regenerate keeps earlier versions).
CREATE TABLE task_generations (
  id            BIGSERIAL   PRIMARY KEY,
  task_id       UUID        NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  version       INTEGER     NOT NULL,
  status        TEXT        NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'RUNNING', 'DONE', 'FAILED', 'CANCELLED')),
  output        TEXT,
  truncated     BOOLEAN     NOT NULL DEFAULT FALSE,           -- hit max_output_tokens
  model         TEXT        NOT NULL,
  effort        TEXT        NOT NULL,
  runs          INTEGER     NOT NULL DEFAULT 1,               -- times queued (Retry adds one)
  job_id        TEXT,
  error_message TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ,
  UNIQUE (task_id, version)
);
CREATE INDEX task_generations_daily ON task_generations (created_at);

CREATE TABLE task_responses (
  id                 BIGSERIAL   PRIMARY KEY,
  task_id            UUID        NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  generation_version INTEGER     NOT NULL,
  pasted_text        TEXT        NOT NULL CHECK (length(pasted_text) BETWEEN 1 AND 100000),  -- FR-84
  review_output      TEXT,
  review_model       TEXT        NOT NULL,
  status             TEXT        NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED', 'RUNNING', 'DONE', 'FAILED', 'CANCELLED')),
  runs               INTEGER     NOT NULL DEFAULT 1,
  job_id             TEXT,
  error_message      TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at        TIMESTAMPTZ
);
CREATE INDEX task_responses_task ON task_responses (task_id, created_at DESC);

-- FR-89: one row per AI call attempt.
CREATE TABLE ai_calls (
  id            BIGSERIAL     PRIMARY KEY,
  task_id       UUID          REFERENCES tasks(id) ON DELETE SET NULL,
  user_id       BIGINT        REFERENCES users(id) ON DELETE SET NULL,
  purpose       TEXT          NOT NULL CHECK (purpose IN ('GENERATE', 'REVIEW')),
  provider      TEXT          NOT NULL,
  model         TEXT          NOT NULL,
  effort        TEXT,
  input_tokens  INTEGER       NOT NULL DEFAULT 0,
  output_tokens INTEGER       NOT NULL DEFAULT 0,
  cost_estimate NUMERIC(14,6) NOT NULL DEFAULT 0,             -- USD
  latency_ms    INTEGER       NOT NULL DEFAULT 0,
  status        TEXT          NOT NULL CHECK (status IN ('OK', 'ERROR', 'CANCELLED', 'REFUSED')),
  error_code    TEXT,
  attempt       INTEGER       NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now()
);
CREATE INDEX ai_calls_created ON ai_calls (created_at);
CREATE INDEX ai_calls_user ON ai_calls (user_id, created_at);

-- FR-88: per-user daily task limit overrides and the global monthly budget.
CREATE TABLE usage_limits (
  id               BIGSERIAL     PRIMARY KEY,
  scope            TEXT          NOT NULL CHECK (scope IN ('USER', 'GLOBAL')),
  user_id          BIGINT        REFERENCES users(id) ON DELETE CASCADE,
  daily_task_limit INTEGER       CHECK (daily_task_limit IS NULL OR daily_task_limit >= 0),
  monthly_budget   NUMERIC(14,2) CHECK (monthly_budget IS NULL OR monthly_budget >= 0),
  budget_currency  TEXT          CHECK (budget_currency IS NULL OR budget_currency IN ('USD', 'INR')),
  spent_this_month NUMERIC(14,2) NOT NULL DEFAULT 0,          -- refreshed after every AI call (display only)
  alerted_80_month TEXT,                                       -- 'YYYY-MM' once the 80% alert went out
  alerted_100_month TEXT,
  updated_by       BIGINT        REFERENCES users(id),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CHECK ((scope = 'USER') = (user_id IS NOT NULL))
);
CREATE UNIQUE INDEX usage_limits_global ON usage_limits (scope) WHERE scope = 'GLOBAL';
CREATE UNIQUE INDEX usage_limits_user ON usage_limits (user_id) WHERE scope = 'USER';
