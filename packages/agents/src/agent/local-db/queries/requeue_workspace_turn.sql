UPDATE kodama_workspace_turns
SET state = 'pending',
    started_at = NULL
WHERE turn_id = :turnId
  AND state = 'running'
RETURNING turn_id AS turnId;
