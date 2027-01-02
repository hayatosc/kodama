UPDATE workspace_extraction_checkpoints
SET
  last_entry_id = :lastEntryId,
  revision = :nextRevision,
  updated_at = :updatedAt
WHERE workspace_id = :workspaceId AND revision = :revision;
