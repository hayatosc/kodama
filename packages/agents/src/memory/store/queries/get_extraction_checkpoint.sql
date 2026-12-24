SELECT last_entry_id AS lastEntryId
FROM extraction_checkpoints
WHERE source_kind = :sourceKind AND source_id = :sourceId;
