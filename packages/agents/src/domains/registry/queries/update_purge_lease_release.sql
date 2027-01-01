UPDATE agents
SET purge_lease_id = NULL, purge_lease_until = NULL
WHERE agent_id = :agentId AND purge_lease_id = :leaseId;
