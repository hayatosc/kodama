ALTER TABLE mcp_requests ADD COLUMN last_attempt_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX mcp_requests_delivery_order ON mcp_requests(last_attempt_at, request_id)
WHERE notified_at IS NULL AND status IN ('ready_for_discovery', 'discovered', 'failed');

CREATE TABLE mcp_revocation_cursor (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  agent_id TEXT NOT NULL,
  credential_id TEXT NOT NULL
);
