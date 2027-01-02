UPDATE agents
SET status = 'deleting', purge_state = 'management', purge_after = :purgeAfter, updated_at = :updatedAt
WHERE agent_id = :agentId AND kind = 'working' AND status = :expected AND updated_at = :expectedAt
  AND EXISTS (
    SELECT 1 FROM agents AS other
    WHERE other.kind = 'working'
      AND other.agent_id != agents.agent_id
      AND other.status NOT IN ('deleting', 'deleted')
  );
