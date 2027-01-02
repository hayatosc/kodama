UPDATE kodama_workspace_turns
SET state = 'failed',
    settled_at = :settledAt,
    error = :error,
    partial_text = ''
WHERE turn_id = :turnId
  AND state IN ('pending', 'running')
RETURNING
  turn_id AS turnId,
  message_id AS messageId,
  agent_id AS agentId,
  state,
  attempt,
  created_at AS createdAt,
  started_at AS startedAt,
  settled_at AS settledAt,
  error,
  result_message_id AS resultMessageId,
  retry_of_turn_id AS retryOfTurnId,
  partial_text AS partialText,
  optional,
  declined,
  round_id AS roundId,
  slot,
  member_generation AS memberGeneration;
