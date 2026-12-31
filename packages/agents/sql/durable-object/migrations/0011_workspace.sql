CREATE TABLE kodama_workspace (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  workspace_id TEXT NOT NULL,
  name TEXT NOT NULL,
  instructions TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'archived')),
  revision INTEGER NOT NULL,
  projection_pending_revision INTEGER NOT NULL DEFAULT 0,
  create_request_id TEXT NOT NULL,
  create_payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  archived_at INTEGER
);

CREATE TABLE kodama_workspace_members (
  agent_id TEXT PRIMARY KEY NOT NULL,
  position INTEGER NOT NULL,
  added_at INTEGER NOT NULL
);

CREATE TABLE kodama_workspace_requests (
  request_id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
