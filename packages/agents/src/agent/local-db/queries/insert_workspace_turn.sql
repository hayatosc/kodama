INSERT INTO kodama_workspace_turns (
  turn_id,
  message_id,
  agent_id,
  state,
  attempt,
  created_at,
  retry_of_turn_id
) VALUES (
  :turnId,
  :messageId,
  :agentId,
  :state,
  :attempt,
  :createdAt,
  :retryOfTurnId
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
  partial_text AS partialText;
