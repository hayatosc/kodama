UPDATE agents
SET status = :status, updated_at = MAX(:updatedAt::int, updated_at + 1), object_status = NULL
WHERE agent_id = :agentId AND status = 'provisioning';
