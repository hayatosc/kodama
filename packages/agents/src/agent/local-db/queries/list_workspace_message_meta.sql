SELECT
  seq,
  message_id AS messageId,
  content,
  context,
  actor_kind AS actorKind,
  actor_agent_id AS actorAgentId,
  mentions_json AS mentionsJson,
  everyone,
  reply_to_message_id AS replyToMessageId,
  created_at AS createdAt
FROM kodama_workspace_messages
WHERE seq >= :fromSeq AND seq <= :toSeq
ORDER BY seq ASC
LIMIT 2;
