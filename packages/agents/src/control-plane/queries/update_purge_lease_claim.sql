UPDATE agents
SET purge_lease_id = :leaseId, purge_lease_until = :until
WHERE agent_id = :agentId
  AND status = 'deleting'
  AND (purge_lease_until IS NULL OR purge_lease_until <= :now)
RETURNING agent_id AS agentId;
