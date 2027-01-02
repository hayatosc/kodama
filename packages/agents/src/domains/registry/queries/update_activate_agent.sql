UPDATE agents
SET status = :status, updated_at = :updatedAt, object_status = NULL
WHERE agent_id = :agentId AND status = 'provisioning' AND updated_at = :expectedAt;
