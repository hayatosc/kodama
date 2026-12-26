INSERT INTO workspaces (
  workspace_id,
  object_name,
  name,
  status,
  member_ids_json,
  projection_revision,
  create_request_id,
  create_payload_json,
  created_at,
  updated_at
) VALUES (
  :workspaceId,
  :objectName,
  :name,
  'creating',
  '[]',
  0,
  :createRequestId,
  :createPayloadJson,
  :createdAt,
  :updatedAt
);
