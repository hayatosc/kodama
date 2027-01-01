SELECT a.agent_id AS agentId,
  MAX(CASE WHEN json_type(selection.value, '$.readOnly') = 'false' THEN 0 ELSE 1 END) AS readOnly
FROM agents AS a
JOIN agent_config_versions AS v ON v.agent_id = a.agent_id AND v.version = a.current_version
JOIN json_each(v.settings_json, '$.mcp') AS selection
WHERE a.kind = 'working' AND a.status NOT IN ('deleting', 'deleted')
  AND json_extract(selection.value, '$.serverId') = :serverId::text
GROUP BY a.agent_id;
