DELETE FROM credential_grants WHERE credential_id IN (
  SELECT credential_id FROM credentials WHERE provider = :serverId AND purpose = 'mcp_server'
);
