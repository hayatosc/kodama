UPDATE memory_records
SET content = :content, search_version = :searchVersion, revision = :nextRevision, updated_at = :updatedAt,
  consolidation_at = (SELECT at FROM consolidation_write_marker)
WHERE id = :id AND status = 'active' AND revision = :revision;
