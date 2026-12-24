SELECT
  seq,
  message_id AS messageId,
  request_id AS requestId,
  payload_hash AS payloadHash,
  actor_kind AS actorKind,
  actor_agent_id AS actorAgentId,
  actor_display_name AS actorDisplayName,
  actor_avatar_json AS actorAvatarJson,
  content,
  mentions_json AS mentionsJson,
  everyone,
  silence,
  reply_to_message_id AS replyToMessageId,
  turn_id AS turnId,
  created_at AS createdAt
FROM kodama_workspace_messages
WHERE message_id != :triggerMessageId
  AND (
    seq <= :upToSeq
    OR reply_to_message_id = :triggerMessageId
    OR (
      actor_kind = 'agent'
      AND reply_to_message_id IN (
        SELECT target.message_id
        FROM kodama_workspace_messages target
        WHERE target.seq <= :upToSeq
      )
    )
  )
ORDER BY seq DESC
LIMIT :limit;
