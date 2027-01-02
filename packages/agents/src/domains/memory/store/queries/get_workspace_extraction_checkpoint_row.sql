SELECT
  workspace_id AS workspaceId,
  last_entry_id AS lastEntryId,
  revision,
  updated_at AS updatedAt
FROM workspace_extraction_checkpoints
WHERE workspace_id = :workspaceId;
