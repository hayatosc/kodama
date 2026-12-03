SELECT
  ref.agent_id || '/' || ref.provider AS cursorKey,
  ref.agent_id AS agentId,
  ref.provider AS provider,
  ref.credential_id AS credentialId,
  credential.status AS credentialStatus
FROM agent_credential_refs AS ref
JOIN credentials AS credential ON credential.credential_id = ref.credential_id
JOIN agents AS agent ON agent.agent_id = ref.agent_id
WHERE credential.status IN ('revoked', 'needs_reauth')
  AND agent.status NOT IN ('provisioning', 'pausing', 'deleting', 'deleted')
  AND ref.agent_id || '/' || ref.provider > :cursor
ORDER BY cursorKey ASC
LIMIT :limit;
