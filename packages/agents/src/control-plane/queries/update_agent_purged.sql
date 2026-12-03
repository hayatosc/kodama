UPDATE agents
SET status = 'deleted', purge_after = NULL, updated_at = :updatedAt
WHERE agent_id = :agentId
  AND status = 'deleting'
  AND purge_state = 'done'
  AND purge_lease_id = :leaseId;
