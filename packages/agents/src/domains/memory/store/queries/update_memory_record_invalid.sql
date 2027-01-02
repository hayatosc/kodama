UPDATE memory_records
SET
  status = 'invalid',
  revision = :nextRevision,
  updated_at = :updatedAt,
  consolidation_at = (SELECT at FROM consolidation_write_marker)
WHERE id = :id AND status = 'active' AND revision = :revision;
