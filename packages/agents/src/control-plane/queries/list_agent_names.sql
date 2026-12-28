SELECT DISTINCT display_name AS displayName
FROM agents
WHERE kind = 'working'
  AND status = 'active'
  AND agent_id <> :exceptAgentId
ORDER BY display_name
LIMIT :limit;
