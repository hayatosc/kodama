UPDATE workspace_files
SET state = :nextState, updated_at = :now
WHERE workspace_id = :workspaceId AND file_id = :fileId AND state = :expectedState;
