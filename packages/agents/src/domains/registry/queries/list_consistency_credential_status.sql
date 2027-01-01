SELECT
  agent.agent_id AS agentId,
  credential.provider AS provider,
  credential.credential_id AS credentialId
FROM agents AS agent
JOIN agent_config_versions AS version
  ON version.agent_id = agent.agent_id AND version.version = agent.current_version
JOIN credentials AS credential
  ON credential.purpose = 'model_provider'
  AND credential.status = 'needs_reauth'
  AND credential.provider = json_extract(version.settings_json, '$.model.provider')
WHERE agent.status NOT IN ('provisioning', 'pausing', 'deleting', 'deleted')
  AND agent.agent_id > :cursor
ORDER BY agent.agent_id ASC
LIMIT :limit;
