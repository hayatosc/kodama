SELECT
  request_id AS requestId,
  kind,
  payload_hash AS payloadHash,
  created_at AS createdAt
FROM kodama_workspace_requests
WHERE request_id = :requestId;
