UPDATE mcp_requests
SET status = 'discovered'
WHERE request_id = :requestId AND status = 'ready_for_discovery' AND credential_id = :credentialId
  AND server_id = :serverId AND server_revision = :revision
  AND EXISTS (
    SELECT 1 FROM mcp_servers AS server
    JOIN credentials AS credential ON credential.credential_id = mcp_requests.credential_id
    WHERE server.server_id = mcp_requests.server_id AND server.revision = mcp_requests.server_revision
      AND credential.status = 'active' AND credential.provider = server.server_id
      AND credential.purpose = 'mcp_server' AND credential.kind IN ('mcp_bearer', 'mcp_oauth')
      AND (credential.expires_at IS NULL OR credential.expires_at > :now)
  );
