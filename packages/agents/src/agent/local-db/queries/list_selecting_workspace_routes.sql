SELECT message_id AS messageId
FROM kodama_workspace_routes
WHERE state = 'selecting'
ORDER BY created_at ASC, message_id ASC;
