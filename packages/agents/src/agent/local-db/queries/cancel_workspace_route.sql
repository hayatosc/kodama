UPDATE kodama_workspace_routes
SET state = 'cancelled',
    updated_at = :now
WHERE message_id = :messageId
  AND state IN ('selecting', 'planning')
RETURNING message_id AS messageId;
