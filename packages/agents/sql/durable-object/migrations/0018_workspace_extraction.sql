CREATE TABLE kodama_workspace_extraction (
  workspace_id TEXT PRIMARY KEY NOT NULL,
  pending_through INTEGER NOT NULL DEFAULT 0,
  enqueued_through INTEGER NOT NULL DEFAULT 0,
  flush_after INTEGER NOT NULL DEFAULT 0
);
