INSERT INTO workspaces (
  workspace_id,
  object_name,
  name,
  status,
  member_ids_json,
  member_participation_json,
  projection_revision,
  last_message_seq,
  read_position,
  active_turn_count,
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
  :memberParticipationJson,
  :projectionRevision,
  :lastMessageSeq,
  :readPosition,
  :activeTurnCount,
  :createRequestId,
  :createPayloadJson,
  :createdAt,
  :updatedAt
)
ON CONFLICT(workspace_id) DO UPDATE SET
  name = excluded.name,
  status = excluded.status,
  member_ids_json = excluded.member_ids_json,
  member_participation_json = excluded.member_participation_json,
  projection_revision = excluded.projection_revision,
  last_message_seq = excluded.last_message_seq,
  read_position = excluded.read_position,
  active_turn_count = excluded.active_turn_count,
  updated_at = excluded.updated_at
WHERE excluded.projection_revision >= workspaces.projection_revision;
