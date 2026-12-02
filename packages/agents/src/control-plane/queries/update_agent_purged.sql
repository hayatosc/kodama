UPDATE agents
SET status = 'deleted', purge_state = 'done', purge_after = NULL, updated_at = :updatedAt
WHERE agent_id = :agentId AND status = 'deleting' AND purge_state = 'object';
