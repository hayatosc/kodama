CREATE TABLE workspace_work_links (
  work_id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  assignee_agent_id TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  revision INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX workspace_work_links_room ON workspace_work_links (workspace_id, updated_at);
