WITH candidates AS (
  SELECT c.agent_id, c.version, json_extract(t.value, '$.modelName') AS name,
         json_extract(t.value, '$.serverId') AS server, json_extract(t.value, '$.digest') AS digest
  FROM agent_config_versions c, json_each(c.settings_json, '$.mcp') t
  WHERE c.agent_id = :agentId AND c.version = :version
    AND json_extract(t.value, '$.readOnly') IS NOT 0
    AND json_extract(c.settings_json, '$.toolPolicy.' || json_extract(t.value, '$.modelName')) = 'ask'
)
SELECT DISTINCT t.model_name AS modelName, t.definition_json AS definitionJson, s.endpoint
FROM candidates c
JOIN mcp_servers s ON s.server_id = c.server
JOIN mcp_tools t ON t.server_id = s.server_id AND t.model_name = c.name AND t.digest = c.digest
  AND t.present = 1 AND t.rejection IS NULL
JOIN audit_log a ON a.target_id = c.agent_id AND a.action = 'mcp.assign'
  AND json_extract(a.detail_json, '$.serverId') = c.server AND json_extract(a.detail_json, '$.readOnly') = 0
JOIN audit_log w ON w.seq = a.seq - 1 AND w.target_id = c.agent_id AND w.action = 'agent.config'
  AND w.at = a.at AND w.op_id NOT LIKE 'agent.config:%'
JOIN agent_config_versions v ON v.agent_id = c.agent_id AND v.version = json_extract(w.detail_json, '$.version')
JOIN agent_config_versions prev ON prev.agent_id = v.agent_id AND prev.version = v.version - 1
JOIN json_each(v.settings_json, '$.mcp') old ON json_extract(old.value, '$.modelName') = c.name
WHERE v.version < c.version AND v.comment = 'Operator selected write-capable MCP tools'
  AND json_extract(old.value, '$.serverId') = c.server AND json_extract(old.value, '$.readOnly') = 0
  AND json_extract(old.value, '$.digest') = c.digest
  AND json_extract(prev.settings_json, '$.toolPolicy.' || c.name) IS NULL
  AND c.version - v.version + 1 = (
    SELECT COUNT(*) FROM agent_config_versions h
    WHERE h.agent_id = c.agent_id AND h.version BETWEEN v.version AND c.version
  )
  AND NOT EXISTS (
    SELECT 1 FROM agent_config_versions h
    WHERE h.agent_id = c.agent_id AND h.version BETWEEN v.version AND c.version
      AND (json_extract(h.settings_json, '$.toolPolicy.' || c.name) IS NOT 'ask'
        OR NOT EXISTS (SELECT 1 FROM json_each(h.settings_json, '$.mcp') tool
          WHERE json_extract(tool.value, '$.modelName') = c.name AND json_extract(tool.value, '$.digest') = c.digest))
  );
