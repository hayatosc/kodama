ALTER TABLE memory_records ADD COLUMN source_kind TEXT NOT NULL DEFAULT 'agent';
ALTER TABLE memory_records ADD COLUMN source_meta_json TEXT;

CREATE TABLE extraction_checkpoints_v2 (
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  last_entry_id INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (source_kind, source_id)
);

INSERT INTO extraction_checkpoints_v2 (source_kind, source_id, last_entry_id, revision, updated_at)
SELECT 'agent', agent_id, last_entry_id, revision, updated_at FROM extraction_checkpoints;

DROP TABLE extraction_checkpoints;

ALTER TABLE extraction_checkpoints_v2 RENAME TO extraction_checkpoints;
