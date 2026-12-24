CREATE TABLE works (
  work_id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  source_agent_id TEXT NOT NULL,
  source_message_id TEXT NOT NULL,
  source_request_id TEXT NOT NULL,
  assignee_agent_id TEXT NOT NULL,
  title TEXT NOT NULL,
  context TEXT NOT NULL,
  input_ids_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting_input', 'waiting_approval', 'paused', 'completed', 'failed', 'cancelled')),
  submission_id INTEGER,
  error TEXT,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (workspace_id, source_request_id)
);
CREATE INDEX works_workspace ON works (workspace_id, created_at);
ALTER TABLE works ADD COLUMN source_content TEXT NOT NULL DEFAULT '';
ALTER TABLE works ADD COLUMN workspace_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE works ADD COLUMN member_generation INTEGER NOT NULL DEFAULT 0;
