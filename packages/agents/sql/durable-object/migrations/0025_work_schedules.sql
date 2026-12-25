CREATE TABLE workspace_work_schedules (
  schedule_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  source_message_id TEXT NOT NULL,
  assignee_agent_id TEXT NOT NULL,
  member_generation INTEGER NOT NULL,
  title TEXT NOT NULL,
  context TEXT NOT NULL,
  input_ids_json TEXT NOT NULL,
  allowed_tools_json TEXT,
  every_seconds INTEGER NOT NULL,
  start_at INTEGER NOT NULL,
  max_executions INTEGER NOT NULL,
  executions INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL,
  next_due INTEGER,
  latest_work_id TEXT,
  latest_request_id TEXT,
  last_command_request_id TEXT,
  last_command_action TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(workspace_id, request_id)
);
CREATE INDEX workspace_work_schedules_due ON workspace_work_schedules(state, next_due);
CREATE TABLE workspace_work_schedule_occurrences (
  occurrence_id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  request_id TEXT NOT NULL UNIQUE,
  work_id TEXT,
  state TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(schedule_id, due_at)
);
CREATE TABLE workspace_work_schedule_commands (
  request_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  schedule_id TEXT NOT NULL,
  action TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, request_id)
);
