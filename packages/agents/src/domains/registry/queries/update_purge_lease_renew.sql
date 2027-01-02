UPDATE agents
SET purge_lease_until = :until
WHERE agent_id = :agentId AND status = 'deleting' AND purge_lease_id = :leaseId
RETURNING agent_id AS agentId;
