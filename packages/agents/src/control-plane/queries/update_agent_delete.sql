UPDATE agents
SET status = 'deleting', purge_state = 'management', purge_after = :purgeAfter, updated_at = :updatedAt
WHERE agent_id = :agentId AND kind = 'working' AND status = :expected AND updated_at = :expectedAt;
