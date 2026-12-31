SELECT credential_id AS credentialId
FROM credentials
WHERE purpose = 'mcp_server'
  AND provider = :serverId
  AND kind = :kind
  AND fingerprint = :fingerprint
  AND status = 'active'
  AND mcp_auth_state IS NULL
ORDER BY created_at
LIMIT 1;
