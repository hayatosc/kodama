SELECT
  workspace_id AS workspaceId,
  object_name AS objectName,
  name,
  instructions,
  status,
  member_ids_json AS memberIdsJson,
  member_participation_json AS memberParticipationJson,
  projection_revision AS projectionRevision,
  last_message_seq AS lastMessageSeq,
  read_position AS readPosition,
  active_turn_count AS activeTurnCount,
  create_request_id AS createRequestId,
  create_payload_json AS createPayloadJson,
  created_at AS createdAt,
  updated_at AS updatedAt
FROM workspaces
WHERE create_request_id = :requestId;
