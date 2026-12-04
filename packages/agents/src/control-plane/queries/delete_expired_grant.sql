DELETE FROM credential_grants
WHERE credential_id = :credentialId
  AND agent_id = :agentId
  AND unreferenced_since <= :before
  AND NOT EXISTS (
    SELECT 1
    FROM agent_credential_refs AS ref
    WHERE ref.agent_id = credential_grants.agent_id
      AND ref.credential_id = credential_grants.credential_id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM mcp_assignments AS assignment
    WHERE assignment.agent_id = credential_grants.agent_id
      AND assignment.credential_id = credential_grants.credential_id
  );
