DELETE FROM memory_records
WHERE id IN (
  SELECT id FROM memory_records WHERE scope = :scope ORDER BY id LIMIT :limit
);
