CREATE TABLE workspaces (
  workspace_id TEXT PRIMARY KEY NOT NULL,
  object_name TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('creating', 'active', 'archived')),
  member_ids_json TEXT NOT NULL DEFAULT '[]',
  projection_revision INTEGER NOT NULL DEFAULT 0,
  create_request_id TEXT NOT NULL,
  create_payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX workspaces_object_name_unique ON workspaces (object_name);
CREATE UNIQUE INDEX workspaces_create_request_id_unique ON workspaces (create_request_id);
CREATE INDEX workspaces_by_status ON workspaces (status, updated_at);
