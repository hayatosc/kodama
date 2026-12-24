UPDATE kodama_workspace_turns
SET state = 'cancelled',
    settled_at = :settledAt,
    error = 'workspace_optional_primary_unavailable',
    partial_text = ''
WHERE state IN ('pending', 'running')
  AND optional = 1
  AND NOT EXISTS (
    SELECT 1
    FROM kodama_workspace_turns p
    WHERE p.message_id = kodama_workspace_turns.message_id
      AND p.optional = 0
      AND p.slot = 0
      AND p.state IN ('pending', 'running', 'completed')
  )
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
