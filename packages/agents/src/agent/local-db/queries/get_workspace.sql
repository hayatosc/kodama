SELECT
  workspace_id AS workspaceId,
  name,
  instructions,
  status,
  revision,
  membership_generation AS membershipGeneration,
  create_request_id AS createRequestId,
  create_payload_json AS createPayloadJson,
  created_at AS createdAt,
  updated_at AS updatedAt,
  archived_at AS archivedAt
FROM kodama_workspace
WHERE id = 1;
