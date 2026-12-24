ALTER TABLE memory_records ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'agent';
ALTER TABLE memory_records ADD COLUMN source_meta_json TEXT;

CREATE TABLE workspace_extraction_checkpoints (
  workspace_id TEXT PRIMARY KEY NOT NULL,
  last_entry_id INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
