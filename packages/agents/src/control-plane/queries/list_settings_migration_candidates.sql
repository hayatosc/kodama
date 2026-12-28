SELECT a.agent_id AS agentId,
  CASE
    WHEN migration.seq IS NOT NULL THEN c.version
    WHEN a.applied_version < c.version AND EXISTS (
      SELECT 1 FROM audit_log discovery_retry
      WHERE discovery_retry.op_id IN (
        'agent.config:' || a.agent_id || ':migrate:workspace-discovery-tools:v1',
        'agent.config:' || a.agent_id || ':migrate:handoff-tools:v1'
      )
    ) THEN c.version
    ELSE 0
  END AS retryVersion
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
    OR (
      a.kind = 'working' AND c.version >= 1
      AND json_array_length(c.settings_json, '$.tools') = 20
      AND NOT EXISTS (
        SELECT 1 FROM json_each(c.settings_json, '$.tools') t
        WHERE t.value NOT IN (
          'current_time', 'send_outbox', 'mcp_registration', 'web_search', 'web_fetch',
          'execute_code', 'create_artifact', 'read_artifact', 'list_artifacts', 'delete_artifact',
          'contact_agent', 'list_contacts', 'contact_status', 'contact_result', 'discover_agents',
          'schedule_task', 'list_scheduled_tasks', 'update_scheduled_task', 'cancel_scheduled_task',
          'create_agent'
        )
      )
      AND json_type(c.settings_json, '$.toolPolicy.discover_workspaces') IS NULL
      AND json_type(c.settings_json, '$.toolPolicy.workspace_overview') IS NULL
      AND json_type(c.settings_json, '$.toolPolicy.workspace_status') IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM agent_config_versions earlier, json_each(earlier.settings_json, '$.tools') t
        WHERE earlier.agent_id = a.agent_id
          AND t.value IN ('discover_workspaces', 'workspace_overview', 'workspace_status')
      )
      AND NOT EXISTS (
        SELECT 1 FROM audit_log discovery_done
        WHERE discovery_done.op_id = 'agent.config:' || a.agent_id || ':migrate:workspace-discovery-tools:v1'
      )
    )
    OR (
      a.kind = 'working' AND a.applied_version < c.version
      AND EXISTS (
        SELECT 1 FROM audit_log discovery_retry
        WHERE discovery_retry.op_id IN (
          'agent.config:' || a.agent_id || ':migrate:workspace-discovery-tools:v1',
          'agent.config:' || a.agent_id || ':migrate:handoff-tools:v1'
        )
      )
    )
    OR (
      a.kind = 'working' AND c.version >= 1
      AND (
        json_array_length(c.settings_json, '$.tools') = 23
        OR (
          json_array_length(c.settings_json, '$.tools') = 20
          AND NOT EXISTS (
            SELECT 1 FROM json_each(c.settings_json, '$.tools') t
            WHERE t.value IN ('discover_workspaces', 'workspace_overview', 'workspace_status')
          )
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM json_each(c.settings_json, '$.tools') t
        WHERE t.value NOT IN (
          'current_time', 'send_outbox', 'mcp_registration', 'web_search', 'web_fetch',
          'execute_code', 'create_artifact', 'read_artifact', 'list_artifacts', 'delete_artifact',
          'contact_agent', 'list_contacts', 'contact_status', 'contact_result', 'discover_agents',
          'schedule_task', 'list_scheduled_tasks', 'update_scheduled_task', 'cancel_scheduled_task',
          'create_agent', 'discover_workspaces', 'workspace_overview', 'workspace_status'
        )
      )
      AND json_type(c.settings_json, '$.toolPolicy.propose_handoff') IS NULL
      AND json_type(c.settings_json, '$.toolPolicy.confirm_handoff') IS NULL
      AND json_type(c.settings_json, '$.toolPolicy.list_handoffs') IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM agent_config_versions earlier, json_each(earlier.settings_json, '$.tools') t
        WHERE earlier.agent_id = a.agent_id
          AND t.value IN ('propose_handoff', 'confirm_handoff', 'list_handoffs')
      )
      AND NOT EXISTS (
        SELECT 1 FROM audit_log handoff_done
        WHERE handoff_done.op_id = 'agent.config:' || a.agent_id || ':migrate:handoff-tools:v1'
      )
    )
  )
ORDER BY a.agent_id
LIMIT :limit;
