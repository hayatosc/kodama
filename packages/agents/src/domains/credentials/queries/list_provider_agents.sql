SELECT DISTINCT a.agent_id AS agentId, a.object_name AS objectName
FROM agents a
INNER JOIN agent_config_versions v
  ON v.agent_id = a.agent_id
  AND v.version IN (a.current_version, a.applied_version)
WHERE json_extract(v.settings_json, '$.model.provider') = :provider::text
  AND a.status NOT IN ('deleting', 'deleted')
ORDER BY a.agent_id;
