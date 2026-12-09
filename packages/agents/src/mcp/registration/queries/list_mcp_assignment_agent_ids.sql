SELECT DISTINCT agent_id AS agentId
FROM mcp_assignments
WHERE credential_id = :credentialId
ORDER BY agent_id
LIMIT 100;
