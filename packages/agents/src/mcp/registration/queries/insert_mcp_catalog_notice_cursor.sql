INSERT INTO mcp_catalog_notice_cursor(singleton, server_id, agent_id)
VALUES (1, :serverId, :agentId)
ON CONFLICT(singleton) DO UPDATE SET server_id = excluded.server_id, agent_id = excluded.agent_id;
