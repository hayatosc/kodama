SELECT message_id AS messageId
FROM kodama_workspace_routes
WHERE state IN ('selecting', 'planning')
ORDER BY message_id ASC;
