UPDATE agents
SET purge_state = :next
WHERE agent_id = :agentId
  AND status = 'deleting'
  AND purge_state = :expected
  AND purge_lease_id = :leaseId;
