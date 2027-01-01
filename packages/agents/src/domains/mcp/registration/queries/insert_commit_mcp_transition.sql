INSERT INTO mcp_commits (operation_id, authorized, created_at)
VALUES (:operationId, changes() = 1, :createdAt);
