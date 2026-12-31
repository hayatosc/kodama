INSERT INTO kodama_workspace (
  id,
  workspace_id,
  name,
  instructions,
  status,
  revision,
  projection_pending_revision,
  create_request_id,
  create_payload_json,
  created_at,
  updated_at
) VALUES (
  1,
  :workspaceId,
  :name,
  :instructions,
  'active',
  1,
  1,
  :createRequestId,
  :createPayloadJson,
  :createdAt,
  :createdAt
);
