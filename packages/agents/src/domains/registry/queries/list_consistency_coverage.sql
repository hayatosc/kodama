SELECT
  agent.agent_id AS agentId,
  CAST(json_extract(version.settings_json, '$.model.provider') AS TEXT) AS provider
FROM agents AS agent
JOIN agent_config_versions AS version
  ON version.agent_id = agent.agent_id AND version.version = agent.current_version
WHERE agent.status NOT IN ('provisioning', 'pausing', 'deleting', 'deleted')
  AND agent.agent_id > :cursor
  AND NOT EXISTS (
    SELECT 1
    FROM credentials AS credential
    WHERE credential.purpose = 'model_provider'
      AND credential.status != 'revoked'
      AND credential.provider = json_extract(version.settings_json, '$.model.provider')
  )
ORDER BY agent.agent_id ASC
LIMIT :limit;
