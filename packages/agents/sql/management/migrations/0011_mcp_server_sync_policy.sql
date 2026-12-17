ALTER TABLE mcp_servers ADD COLUMN sync_enabled BOOL NOT NULL DEFAULT 0 CHECK (sync_enabled IN (0, 1));
ALTER TABLE mcp_servers ADD COLUMN sync_tool_ids_json TEXT;
ALTER TABLE mcp_servers ADD COLUMN sync_read_only BOOL NOT NULL DEFAULT 1 CHECK (sync_read_only IN (0, 1));
ALTER TABLE mcp_servers ADD COLUMN sync_credential_id TEXT;
ALTER TABLE mcp_servers ADD COLUMN sync_version INTEGER NOT NULL DEFAULT 0 CHECK (sync_version >= 0);
