UPDATE credential_grants
SET unreferenced_since = :since
WHERE credential_id = :credentialId
  AND agent_id = :agentId
  AND unreferenced_since IS NULL
  AND reference_generation = :generation::int
  AND COALESCE(grant_id, '') = :grantId::text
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
