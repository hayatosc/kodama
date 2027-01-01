WITH input AS (
  SELECT :credentialId::nullable(text) AS credentialId, :createdAt::integer AS createdAt
)
INSERT INTO mcp_commits (operation_id, authorized, created_at)
SELECT :operationId, EXISTS (
  SELECT 1
  FROM mcp_servers
  WHERE server_id = :serverId
    AND revision = :revision
    AND catalog_version = :catalogVersion
    AND (input.credentialId IS NULL OR EXISTS (
      SELECT 1 FROM credentials AS credential
      WHERE credential.credential_id = input.credentialId AND credential.provider = mcp_servers.server_id
        AND credential.purpose = 'mcp_server' AND credential.kind IN ('mcp_bearer', 'mcp_oauth')
        AND credential.status = 'active'
        AND (credential.expires_at IS NULL OR credential.expires_at > input.createdAt)
    ))
), input.createdAt
FROM input;
