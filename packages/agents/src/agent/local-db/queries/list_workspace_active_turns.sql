SELECT
  t.turn_id AS turnId,
  t.message_id AS messageId,
  t.agent_id AS agentId,
  t.state,
  t.attempt,
  t.created_at AS createdAt,
  t.started_at AS startedAt,
  t.settled_at AS settledAt,
  t.error,
  t.result_message_id AS resultMessageId,
  t.retry_of_turn_id AS retryOfTurnId,
  t.partial_text AS partialText,
  optional,
  declined,
  t.round_id AS roundId,
  t.slot,
  t.member_generation AS memberGeneration
FROM kodama_workspace_turns t
JOIN kodama_workspace_messages m ON m.message_id = t.message_id
WHERE t.state IN ('pending', 'running')
ORDER BY m.seq ASC, t.slot ASC, t.attempt ASC, t.turn_id ASC;
