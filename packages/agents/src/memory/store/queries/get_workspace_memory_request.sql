SELECT payload_hash AS payloadHash, result_json AS resultJson
FROM workspace_memory_requests
WHERE workspace_id = :workspaceId AND request_id = :requestId;
