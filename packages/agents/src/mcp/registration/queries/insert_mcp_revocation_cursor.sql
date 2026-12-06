INSERT INTO mcp_revocation_cursor(singleton, agent_id, credential_id)
VALUES (1, :agentId, :credentialId)
ON CONFLICT(singleton) DO UPDATE SET agent_id = excluded.agent_id, credential_id = excluded.credential_id;
