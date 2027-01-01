INSERT INTO agent_write_fences (operation_id, admitted)
VALUES (
  :operationId,
  EXISTS (
    SELECT 1
    FROM agents
    WHERE agent_id = :agentId
      AND status = 'deleting'
      AND purge_state = :state
      AND purge_lease_id = :leaseId
  )
);
