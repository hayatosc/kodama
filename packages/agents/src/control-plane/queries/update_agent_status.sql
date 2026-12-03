UPDATE agents
SET status = :status, updated_at = :updatedAt, object_status = NULL
WHERE agent_id = :agentId
  AND kind = 'working'
  AND status = :expected
  AND updated_at = :expectedAt;
