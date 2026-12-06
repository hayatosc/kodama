UPDATE agent_config_versions
SET settings_json = json_set(settings_json, '$.model.modelId', :modelId)
WHERE agent_id = :agentId
  AND version = :version;
