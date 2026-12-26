SELECT
  a.agent_id AS agentId,
  v.settings_json AS settingsJson
FROM agents a
JOIN agent_config_versions v
  ON v.agent_id = a.agent_id
 AND v.version = a.current_version
WHERE a.agent_id IN (SELECT value FROM json_each(:agentIdsJson));
