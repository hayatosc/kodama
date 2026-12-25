UPDATE workspace_files SET state = 'deleted', updated_at = :updatedAt
WHERE file_id = :fileId AND workspace_id = :workspaceId;
