SELECT
  source_kind AS sourceKind,
  source_id AS sourceId,
  last_entry_id AS lastEntryId,
  revision,
  updated_at AS updatedAt
FROM extraction_checkpoints
WHERE source_kind = :sourceKind AND source_id = :sourceId;
