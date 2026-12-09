CREATE INDEX mcp_assignments_server_agent ON mcp_assignments(server_id, agent_id);

CREATE TABLE mcp_catalog_notice_cursor (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  server_id TEXT NOT NULL,
  agent_id TEXT NOT NULL
);
