SELECT DISTINCT a.agent_id AS agentId, c.credential_id AS credentialId
FROM agents AS a
JOIN agent_config_versions AS v ON v.agent_id = a.agent_id AND v.version = a.current_version
JOIN json_each(v.settings_json, '$.mcp') AS selection
JOIN credentials AS c ON c.credential_id = json_extract(selection.value, '$.credentialId')
WHERE a.kind = 'working' AND c.purpose = 'mcp_server' AND c.status != 'active'
  AND (a.agent_id, c.credential_id) > (
    COALESCE((SELECT agent_id FROM mcp_revocation_cursor WHERE singleton = 1), ''),
    COALESCE((SELECT credential_id FROM mcp_revocation_cursor WHERE singleton = 1), '')
  )
ORDER BY a.agent_id, c.credential_id
LIMIT :limit::integer;
