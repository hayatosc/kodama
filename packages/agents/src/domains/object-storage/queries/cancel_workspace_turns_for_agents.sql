UPDATE kodama_workspace_turns
SET state = 'cancelled',
    partial_text = '',
    settled_at = :settledAt
WHERE state IN ('pending', 'running')
  AND agent_id IN (SELECT value FROM json_each(:agentIdsJson))
RETURNING turn_id AS turnId;
