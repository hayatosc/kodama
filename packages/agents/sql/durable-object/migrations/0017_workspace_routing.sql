CREATE TABLE kodama_workspace_routes (
  message_id TEXT PRIMARY KEY NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('selecting', 'planned', 'cancelled', 'failed')),
  candidates_json TEXT NOT NULL,
  selected_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
