SELECT DISTINCT t.value AS tool
FROM agent_config_versions c, json_each(c.settings_json, '$.tools') t
WHERE c.agent_id = :agentId
  AND t.value IN (SELECT value FROM json_each(:toolsJson));
