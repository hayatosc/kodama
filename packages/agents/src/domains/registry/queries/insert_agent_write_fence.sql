INSERT INTO agent_write_fences (operation_id, admitted)
VALUES (
  :operationId,
  EXISTS (
    SELECT 1
    FROM agents
    WHERE agent_id = :agentId AND status NOT IN ('deleting', 'deleted')
      AND display_name = COALESCE(:expectedDisplayName::nullable(text), display_name)
  )
);
