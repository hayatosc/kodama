UPDATE kodama_workspace_turns
SET partial_text = :partialText
WHERE turn_id = :turnId
  AND state = 'running'
RETURNING turn_id AS turnId;
