SELECT
  m.seq,
  m.message_id AS messageId,
  m.request_id AS requestId,
  m.payload_hash AS payloadHash,
  m.work_id AS workId,
  m.work_report_receipt AS workReportReceipt,
  m.actor_kind AS actorKind,
  m.actor_agent_id AS actorAgentId,
  m.actor_display_name AS actorDisplayName,
  m.actor_avatar_json AS actorAvatarJson,
  m.content,
  m.context,
  m.files_json AS filesJson,
  m.mentions_json AS mentionsJson,
  m.everyone,
  m.silence,
  m.reply_to_message_id AS replyToMessageId,
  m.turn_id AS turnId,
  m.created_at AS createdAt,
  target.seq AS replyTargetSeq
FROM kodama_workspace_messages AS m
LEFT JOIN kodama_workspace_messages AS target ON target.message_id = m.reply_to_message_id
WHERE m.message_id != :triggerMessageId
  AND (
    m.seq <= :upToSeq
    OR (
      m.actor_kind = 'agent'
      AND m.reply_to_message_id IN (
        SELECT target.message_id
        FROM kodama_workspace_messages target
        WHERE target.message_id = :triggerMessageId OR target.seq <= :upToSeq
      )
    )
  )
ORDER BY m.seq DESC
LIMIT :limit;
