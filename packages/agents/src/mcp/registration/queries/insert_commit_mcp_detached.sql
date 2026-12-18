INSERT INTO mcp_commits (operation_id, authorized, created_at)
VALUES (
  :operationId,
  NOT EXISTS (
    SELECT 1 FROM agents AS a
    JOIN agent_config_versions AS v ON v.agent_id = a.agent_id AND v.version = a.current_version
    JOIN json_each(v.settings_json, '$.mcp') AS selection
    WHERE a.kind = 'working' AND a.status NOT IN ('deleting', 'deleted')
      AND json_extract(selection.value, '$.serverId') = :serverId::text
  ),
  :createdAt
);
