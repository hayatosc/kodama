WITH input AS (
  SELECT
    :cursorUpdatedAt::nullable(integer) AS cursorUpdatedAt,
    :cursorWorkspaceId::nullable(text) AS cursorWorkspaceId
)
SELECT
  w.workspace_id AS workspaceId,
  w.object_name AS objectName,
  w.name,
  w.instructions AS instructions,
  w.status,
  w.member_ids_json AS memberIdsJson,
  w.member_participation_json AS memberParticipationJson,
  w.projection_revision AS projectionRevision,
  w.last_message_seq AS lastMessageSeq,
  w.read_position AS readPosition,
  w.active_turn_count AS activeTurnCount,
  w.create_request_id AS createRequestId,
  w.create_payload_json AS createPayloadJson,
  w.created_at AS createdAt,
  w.updated_at AS updatedAt
FROM workspaces w
CROSS JOIN input
WHERE w.status != 'creating'
  AND (
    input.cursorUpdatedAt IS NULL
    OR w.updated_at < input.cursorUpdatedAt
    OR (w.updated_at = input.cursorUpdatedAt AND w.workspace_id < input.cursorWorkspaceId)
  )
ORDER BY w.updated_at DESC, w.workspace_id DESC
LIMIT :limit;
