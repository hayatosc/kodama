UPDATE agents
SET purge_state = :next, slug = CASE WHEN :releaseSlug = 1 THEN NULL ELSE slug END
WHERE agent_id = :agentId
  AND status = 'deleting'
  AND purge_state = :expected
  AND purge_lease_id = :leaseId;
