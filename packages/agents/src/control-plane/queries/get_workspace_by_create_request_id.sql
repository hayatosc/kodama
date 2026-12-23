SELECT
  workspace_id AS workspaceId,
  object_name AS objectName,
  name,
  status,
  member_ids_json AS memberIdsJson,
  projection_revision AS projectionRevision,
  create_request_id AS createRequestId,
  create_payload_json AS createPayloadJson,
  created_at AS createdAt,
  updated_at AS updatedAt
FROM workspaces
WHERE create_request_id = :requestId;
