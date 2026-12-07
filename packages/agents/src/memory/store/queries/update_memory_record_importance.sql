UPDATE memory_records
SET importance = :importance, revision = :nextRevision, updated_at = :updatedAt
WHERE id = :id AND status = 'active' AND revision = :revision;
