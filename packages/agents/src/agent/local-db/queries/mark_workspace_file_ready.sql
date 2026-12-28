UPDATE workspace_files SET state = 'ready',
    ever_ready = 1, updated_at = :updatedAt
WHERE file_id = :fileId AND workspace_id = :workspaceId AND state = 'uploading';
