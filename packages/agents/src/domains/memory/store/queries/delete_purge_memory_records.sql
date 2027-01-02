DELETE FROM memory_records
WHERE id IN (
  SELECT r.id
  FROM memory_records AS r
  WHERE r.scope = :scope
    AND NOT EXISTS (SELECT 1 FROM memory_terms AS t WHERE t.record_id = r.id)
    AND NOT EXISTS (
      SELECT 1 FROM memory_ledger AS l WHERE l.target = 'record' AND l.target_id = r.id
    )
    AND NOT EXISTS (
      SELECT 1 FROM revision_claims AS c WHERE c.target = 'record' AND c.target_id = r.id
    )
  ORDER BY r.id
  LIMIT :limit
);
