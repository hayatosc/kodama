CREATE TABLE main_agent (
  singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
  agent_id TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  generation INTEGER NOT NULL DEFAULT 1
);
