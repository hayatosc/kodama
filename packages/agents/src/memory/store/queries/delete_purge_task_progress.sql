DELETE FROM task_progress
WHERE (agent_id, slug) IN (
  SELECT agent_id, slug FROM task_progress WHERE agent_id = :agentId LIMIT :limit
);
