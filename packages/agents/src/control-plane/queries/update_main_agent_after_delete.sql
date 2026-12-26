UPDATE system_settings
SET value_json = (
  SELECT json_quote(agent_id)
  FROM agents
  WHERE kind = 'working' AND status NOT IN ('deleting', 'deleted')
  ORDER BY (status = 'active') DESC, created_at, agent_id
  LIMIT 1
)
WHERE key = :key
  AND value_json = json_quote(:agentId)
  AND EXISTS (SELECT 1 FROM agents WHERE agent_id = :agentId AND status = 'deleting');
