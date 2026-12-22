SELECT a.agent_id AS agentId, CASE WHEN migration.seq IS NOT NULL THEN c.version ELSE 0 END AS retryVersion
FROM agents a
JOIN agent_config_versions c ON c.agent_id = a.agent_id AND c.version = a.current_version
LEFT JOIN audit_log migration ON a.applied_version < c.version AND c.source = 'system'
  AND migration.op_id = 'agent.config:' || a.agent_id ||
    CASE WHEN a.agent_id = :memoryAgentId THEN ':seed:memory-agent-preset:v'
      ELSE ':migrate:inherited-read-asks:v' END || (c.version - 1)
WHERE a.agent_id > :cursor AND a.status IN ('active', 'paused')
  AND a.agent_id = COALESCE(:onlyAgent::nullable(text), a.agent_id)
  AND (a.purge_state IS NULL OR a.purge_state NOT IN ('object', 'done'))
  AND (
    migration.seq IS NOT NULL
    OR (a.agent_id = :memoryAgentId AND json_type(c.settings_json, '$.preset') IS NULL)
    OR (a.kind = 'working' AND c.version > 1 AND EXISTS (
      SELECT 1 FROM json_each(c.settings_json, '$.mcp') t
      WHERE json_extract(t.value, '$.readOnly') IS NOT 0
        AND json_extract(c.settings_json, '$.toolPolicy.' || json_extract(t.value, '$.modelName')) = 'ask'
    ))
  )
ORDER BY a.agent_id
LIMIT :limit;
