CREATE TABLE kodama_workspace_messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT NOT NULL UNIQUE,
  request_id TEXT NOT NULL UNIQUE,
  payload_hash TEXT NOT NULL,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('operator', 'agent', 'system')),
  actor_agent_id TEXT,
  actor_display_name TEXT,
  actor_avatar_json TEXT,
  content TEXT NOT NULL,
  mentions_json TEXT NOT NULL,
  reply_to_message_id TEXT,
  turn_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE kodama_workspace_turns (
  turn_id TEXT PRIMARY KEY NOT NULL,
  message_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'completed', 'failed', 'cancelled')),
  attempt INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  settled_at INTEGER,
  error TEXT,
  result_message_id TEXT,
  retry_of_turn_id TEXT
);

CREATE INDEX kodama_workspace_turns_message_agent ON kodama_workspace_turns (message_id, agent_id, attempt);

CREATE TABLE kodama_workspace_reads (
  reader_id TEXT PRIMARY KEY NOT NULL,
  last_read_seq INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

ALTER TABLE kodama_workspace_requests ADD COLUMN result_id TEXT;
