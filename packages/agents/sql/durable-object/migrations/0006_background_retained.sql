CREATE TABLE kodama_background_retained (
  conversation_id TEXT PRIMARY KEY NOT NULL,
  head INTEGER NOT NULL,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
