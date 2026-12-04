SELECT
  grant_row.credential_id || '/' || grant_row.agent_id AS cursorKey,
  grant_row.credential_id AS credentialId,
  grant_row.agent_id AS agentId,
  grant_row.unreferenced_since AS unreferencedSince,
  grant_row.reference_generation AS referenceGeneration,
  COALESCE(grant_row.grant_id, '') AS grantId,
  EXISTS (
    SELECT 1
    FROM agent_credential_refs AS ref
    WHERE ref.agent_id = grant_row.agent_id AND ref.credential_id = grant_row.credential_id
  )
  OR EXISTS (
    SELECT 1
    FROM mcp_assignments AS assignment
    WHERE assignment.agent_id = grant_row.agent_id
      AND assignment.credential_id = grant_row.credential_id
  ) AS referenced
FROM credential_grants AS grant_row
WHERE grant_row.credential_id || '/' || grant_row.agent_id > :cursor
ORDER BY cursorKey ASC
LIMIT :limit;
