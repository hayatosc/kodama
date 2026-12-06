SELECT credential_id
FROM credentials
WHERE credential_id = :credentialId AND purpose = 'mcp_server'
  AND kind = 'mcp_oauth' AND status = 'active'
  AND revision = :revision AND lease_id IS NULL;
