SELECT
  ma.agent_id AS agentId,
  a.kind AS kind,
  a.status AS status,
  ma.generation AS generation
FROM main_agent AS ma
INNER JOIN agents AS a ON a.agent_id = ma.agent_id
WHERE ma.singleton = 1 AND ma.agent_id = :agentId;
