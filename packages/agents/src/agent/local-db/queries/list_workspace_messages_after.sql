SELECT
  seq,
  message_id AS messageId,
  request_id AS requestId,
  payload_hash AS payloadHash,
  work_id AS workId,
  work_report_receipt AS workReportReceipt,
  actor_kind AS actorKind,
  actor_agent_id AS actorAgentId,
  actor_display_name AS actorDisplayName,
  actor_avatar_json AS actorAvatarJson,
  content,
  context,
  files_json AS filesJson,
  mentions_json AS mentionsJson,
  everyone,
  silence,
  reply_to_message_id AS replyToMessageId,
  turn_id AS turnId,
  created_at AS createdAt
FROM kodama_workspace_messages
WHERE seq > :afterSeq AND seq <= :throughSeq
ORDER BY seq ASC
LIMIT :limit;
