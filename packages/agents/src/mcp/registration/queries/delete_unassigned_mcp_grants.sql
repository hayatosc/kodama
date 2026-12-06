DELETE FROM credential_grants
WHERE agent_id = :agentId
  AND credential_id IN (
    SELECT credential_id FROM credentials
    WHERE provider = :serverId AND purpose = 'mcp_server'
  )
  AND NOT EXISTS (
    SELECT 1 FROM mcp_assignments
    WHERE mcp_assignments.agent_id = credential_grants.agent_id
      AND mcp_assignments.credential_id = credential_grants.credential_id
  );
