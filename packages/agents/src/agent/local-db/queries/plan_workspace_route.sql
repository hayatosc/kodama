UPDATE kodama_workspace_routes
SET state = 'planned',
    selected_json = :selectedJson,
    updated_at = :now
WHERE message_id = :messageId
  AND state = 'selecting'
RETURNING message_id AS messageId;
