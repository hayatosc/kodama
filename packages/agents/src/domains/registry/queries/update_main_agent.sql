UPDATE main_agent
SET agent_id = :agentId, updated_at = :updatedAt, generation = generation + 1
WHERE singleton = 1
  AND agent_id = :expectedAgentId
  AND generation = :expectedGeneration
  AND EXISTS (
    SELECT 1 FROM agents
    WHERE agent_id = :agentId AND kind = 'working' AND status = 'active'
  )
RETURNING agent_id AS agentId, updated_at AS updatedAt, generation;
