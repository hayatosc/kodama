UPDATE workspace_files SET state = :state, updated_at = :updatedAt
WHERE file_id = :fileId AND workspace_id = :workspaceId;
