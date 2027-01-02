UPDATE mcp_requests SET status = 'failed', credential_id = NULL
WHERE server_id = :serverId AND status NOT IN ('discovered', 'failed');
