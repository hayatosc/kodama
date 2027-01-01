DELETE FROM skills
WHERE (agent_id, name) IN (
  SELECT agent_id, name FROM skills WHERE agent_id = :agentId LIMIT :limit
);
