WITH input AS (
  SELECT
    :status::nullable(text) AS status,
    :query::nullable(text) AS query,
    :memberAgentId::nullable(text) AS memberAgentId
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
WHERE (input.status IS NULL OR w.status = input.status OR (w.status = 'creating' AND input.status = 'active'))
  AND (input.query IS NULL OR instr(lower(w.name), lower(input.query)) > 0)
  AND (
    input.memberAgentId IS NULL
    OR EXISTS (
      SELECT 1
      FROM json_each(w.member_ids_json)
      WHERE json_each.value = input.memberAgentId
    )
  )
ORDER BY w.updated_at DESC, w.workspace_id DESC;
