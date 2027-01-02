INSERT INTO agent_write_fences (operation_id, admitted)
VALUES (
  :operationId,
  EXISTS (
    SELECT 1
    FROM agents
    WHERE agent_id = :agentId
      AND status <> 'deleted'
      AND purge_state IS NOT 'done'
  )
  OR (
    :agentId LIKE 'work:%'
    AND EXISTS (
      SELECT 1 FROM works WHERE work_id = substr(:agentId, 6)
    )
  )
);
