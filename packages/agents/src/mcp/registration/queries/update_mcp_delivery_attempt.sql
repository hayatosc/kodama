UPDATE mcp_requests SET last_attempt_at = :now WHERE request_id = :requestId AND notified_at IS NULL;
