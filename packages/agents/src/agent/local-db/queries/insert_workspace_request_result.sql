INSERT INTO kodama_workspace_requests (
  request_id,
  kind,
  payload_hash,
  created_at,
  result_id
) VALUES (
  :requestId,
  :kind,
  :payloadHash,
  :createdAt,
  :resultId
);
