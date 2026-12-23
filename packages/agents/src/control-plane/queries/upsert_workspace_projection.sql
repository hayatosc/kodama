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
  :status,
  :memberIdsJson,
  :projectionRevision,
  :createRequestId,
  :createPayloadJson,
  :createdAt,
  :updatedAt
)
ON CONFLICT(workspace_id) DO UPDATE SET
  name = excluded.name,
  status = excluded.status,
  member_ids_json = excluded.member_ids_json,
  projection_revision = excluded.projection_revision,
  updated_at = excluded.updated_at
WHERE excluded.projection_revision >= workspaces.projection_revision;
