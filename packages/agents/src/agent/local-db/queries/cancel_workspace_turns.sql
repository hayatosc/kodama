UPDATE kodama_workspace_turns
SET state = 'cancelled',
    settled_at = :settledAt
WHERE state IN ('pending', 'running')
RETURNING turn_id AS turnId;
