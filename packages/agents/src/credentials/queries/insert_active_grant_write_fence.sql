INSERT INTO agent_write_fences (operation_id, admitted)
VALUES (
  :operationId,
  EXISTS (
    SELECT 1
    FROM credential_grants AS grant_row
    JOIN credentials AS credential ON credential.credential_id = grant_row.credential_id
    WHERE grant_row.credential_id = :credentialId
      AND grant_row.agent_id = :agentId
      AND credential.status = 'active'
  )
);
