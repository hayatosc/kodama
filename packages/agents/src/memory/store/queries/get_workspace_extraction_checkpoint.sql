SELECT last_entry_id AS lastEntryId
FROM workspace_extraction_checkpoints
WHERE workspace_id = :workspaceId;
