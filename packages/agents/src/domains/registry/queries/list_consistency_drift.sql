SELECT
  agent.agent_id AS agentId,
  agent.current_version AS currentVersion,
  agent.applied_version AS appliedVersion
FROM agents AS agent
JOIN agent_config_versions AS version
  ON version.agent_id = agent.agent_id AND version.version = agent.current_version
WHERE agent.current_version != agent.applied_version
  AND agent.status NOT IN ('provisioning', 'pausing', 'deleting', 'deleted')
  AND version.created_at <= :before
  AND agent.agent_id > :cursor
ORDER BY agent.agent_id ASC
LIMIT :limit;
