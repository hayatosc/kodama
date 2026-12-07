SELECT DISTINCT server_id AS serverId, agent_id AS agentId
FROM mcp_assignments
WHERE (server_id, agent_id) > (
  COALESCE((SELECT server_id FROM mcp_catalog_notice_cursor WHERE singleton = 1), ''),
  COALESCE((SELECT agent_id FROM mcp_catalog_notice_cursor WHERE singleton = 1), '')
)
ORDER BY server_id, agent_id
LIMIT :limit::integer;
