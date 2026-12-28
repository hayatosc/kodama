CREATE TABLE workspace_files (
  file_id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('operator', 'dm_import', 'work')),
  payload_hash TEXT NOT NULL,
  author_agent_id TEXT,
  source_work_id TEXT,
  source_message_id TEXT,
  filename TEXT NOT NULL,
  media_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL CHECK (state IN ('uploading', 'ready', 'deleting', 'deleted')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  UNIQUE (workspace_id, source_kind, request_id)
);
CREATE INDEX workspace_files_room ON workspace_files (workspace_id, created_at DESC, file_id DESC);
CREATE INDEX workspace_files_cleanup ON workspace_files (state, expires_at, created_at);
