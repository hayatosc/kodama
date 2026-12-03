INSERT INTO agent_write_fences (operation_id, admitted)
VALUES (
  :operationId,
  EXISTS (
    SELECT 1
    FROM credential_grants
    WHERE credential_id = :credentialId AND agent_id = :agentId
  )
);
