INSERT INTO extraction_checkpoints (source_kind, source_id, last_entry_id, revision, updated_at)
VALUES (:sourceKind, :sourceId, :lastEntryId, 0, :updatedAt);
