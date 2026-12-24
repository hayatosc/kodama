CREATE TABLE work_operations (
  work_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  action TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (work_id, request_id)
);
CREATE INDEX works_assignee ON works (assignee_agent_id, created_at);
