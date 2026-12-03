WITH input AS (
  SELECT
    :operationId::text AS operationId,
    :credentialId::text AS credentialId,
    :reviewedJson::text AS reviewedJson
)
INSERT INTO credential_revoke_fences (operation_id, admitted)
SELECT
  input.operationId,
  NOT EXISTS (
    SELECT 1
    FROM agent_credential_refs AS ref
    WHERE ref.credential_id = input.credentialId
      AND ref.agent_id NOT IN (SELECT CAST(value AS TEXT) FROM json_each(input.reviewedJson))
  )
  AND NOT EXISTS (
    SELECT 1
    FROM credential_grants AS grant_row
    WHERE grant_row.credential_id = input.credentialId
      AND grant_row.agent_id NOT IN (SELECT CAST(value AS TEXT) FROM json_each(input.reviewedJson))
  )
FROM input;
