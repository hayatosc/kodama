CREATE TABLE handoffs (
  handoff_key TEXT PRIMARY KEY NOT NULL,
  source_agent_id TEXT NOT NULL,
  source_request_id TEXT NOT NULL,
  source_submission_ids_json TEXT NOT NULL DEFAULT '[]',
  main_agent_id TEXT NOT NULL,
  main_generation INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('proposed', 'sending', 'opened', 'sent', 'dismissed', 'failed')),
  action TEXT NOT NULL CHECK (action IN ('open', 'send')),
  candidate_workspace_ids_json TEXT NOT NULL DEFAULT '[]',
  selected_workspace_id TEXT,
  new_workspace_json TEXT,
  request_text TEXT NOT NULL,
  summary TEXT,
  receipt_message_id TEXT,
  result_workspace_id TEXT,
  result_message_id TEXT,
  destination_link TEXT,
  error TEXT,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX handoffs_source ON handoffs (source_agent_id, source_request_id, updated_at);
