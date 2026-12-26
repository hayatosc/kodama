UPDATE kodama_workspace_turns
SET state = 'failed',
    settled_at = :settledAt,
    error = :error
WHERE state = 'running'
RETURNING turn_id AS turnId, agent_id AS agentId;
