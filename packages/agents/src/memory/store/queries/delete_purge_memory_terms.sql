DELETE FROM memory_terms
WHERE record_id IN (
  SELECT id FROM memory_records WHERE scope = :scope ORDER BY id LIMIT :limit
);
