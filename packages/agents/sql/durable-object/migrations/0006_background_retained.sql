CREATE TABLE kodama_background_retained (
  conversation_id TEXT NOT NULL,
  head INTEGER NOT NULL,
  summary TEXT NOT NULL,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, head)
) STRICT;
