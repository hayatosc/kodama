SELECT COUNT(*) AS count
FROM workspaces
WHERE name = :name AND workspace_id != :excludeId;
