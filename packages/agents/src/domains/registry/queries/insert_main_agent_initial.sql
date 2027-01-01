INSERT INTO main_agent (singleton, agent_id, updated_at, generation)
SELECT 1, :agentId, :updatedAt, 1
WHERE NOT EXISTS (SELECT 1 FROM main_agent WHERE singleton = 1)
  AND EXISTS (
    SELECT 1 FROM agents
    WHERE agent_id = :agentId AND kind = 'working' AND status = 'active'
  )
RETURNING agent_id AS agentId, updated_at AS updatedAt, generation;
