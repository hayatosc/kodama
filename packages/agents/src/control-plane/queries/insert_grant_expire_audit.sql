INSERT INTO audit_log (op_id, at, source, action, target_kind, target_id, detail_json)
SELECT
  :opId::text,
  :at::int,
  'system',
  'credential.grant.expire',
  'agent',
  grant_row.agent_id,
  :detailJson::text
FROM credential_grants AS grant_row
WHERE grant_row.credential_id = :credentialId
  AND grant_row.agent_id = :agentId
  AND grant_row.unreferenced_since <= :before
  AND NOT EXISTS (
    SELECT 1
    FROM agent_credential_refs AS ref
    WHERE ref.agent_id = grant_row.agent_id AND ref.credential_id = grant_row.credential_id
  )
  AND NOT EXISTS (
    SELECT 1
    FROM mcp_assignments AS assignment
    WHERE assignment.agent_id = grant_row.agent_id
      AND assignment.credential_id = grant_row.credential_id
  )
ON CONFLICT (op_id) DO NOTHING;
