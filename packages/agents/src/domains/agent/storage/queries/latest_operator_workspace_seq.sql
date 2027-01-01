SELECT COALESCE(MAX(seq), 0) AS seq
FROM kodama_workspace_messages
WHERE actor_kind = 'operator';
