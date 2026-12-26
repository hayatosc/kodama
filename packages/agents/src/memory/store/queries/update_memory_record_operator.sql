UPDATE memory_records
SET importance = :importance,
  source_meta_json = :sourceMetaJson::nullable(text),
  observed_at = :observedAt,
  revision = :nextRevision,
  updated_at = :updatedAt
WHERE id = :id AND status = 'active' AND revision = :revision;
