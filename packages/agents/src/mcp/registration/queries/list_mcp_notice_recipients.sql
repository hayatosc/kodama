SELECT DISTINCT agent_id AS agentId, server_id AS serverId
FROM mcp_assignments
WHERE server_id = :serverId;
