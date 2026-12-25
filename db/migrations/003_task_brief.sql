-- The task statement the expert pastes when creating a task. It reaches the AI as {{task_brief}}
-- (or appended to the user prompt when a template doesn't place it), and the reviewer sees it too.
ALTER TABLE tasks ADD COLUMN brief TEXT NOT NULL DEFAULT '' CHECK (length(brief) <= 50000);
