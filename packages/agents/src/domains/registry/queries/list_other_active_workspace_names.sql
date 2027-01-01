SELECT name
FROM workspaces
WHERE status = 'active' AND workspace_id != :excludeId;
