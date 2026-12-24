UPDATE extraction_checkpoints
SET
  last_entry_id = :lastEntryId,
  revision = :nextRevision,
  updated_at = :updatedAt
WHERE source_kind = :sourceKind AND source_id = :sourceId AND revision = :revision;
