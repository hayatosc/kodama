CREATE TABLE kodama_workspace_routes (
  message_id TEXT PRIMARY KEY NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('selecting', 'planning', 'planned', 'cancelled', 'failed')),
  candidates_json TEXT NOT NULL,
  generations_json TEXT NOT NULL DEFAULT '{}',
  selected_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

ALTER TABLE kodama_workspace_messages ADD COLUMN silence INTEGER NOT NULL DEFAULT 0;
