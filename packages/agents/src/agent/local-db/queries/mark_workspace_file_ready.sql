UPDATE workspace_files SET state = 'ready', updated_at = :updatedAt
WHERE file_id = :fileId AND workspace_id = :workspaceId AND state = 'uploading';
