UPDATE mcp_requests
SET status = 'awaiting_owner_auth'
WHERE request_id = :requestId AND server_id = :serverId AND server_revision = :revision
  AND status = 'registered_unverified' AND expires_at > :now;
