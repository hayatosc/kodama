CREATE TABLE work_operations (
  work_id TEXT NOT NULL REFERENCES works(work_id) ON DELETE CASCADE,
  request_id TEXT NOT NULL,
  action TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (work_id, request_id)
);
