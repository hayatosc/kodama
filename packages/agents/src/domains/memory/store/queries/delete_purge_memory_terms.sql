DELETE FROM memory_terms
WHERE (term, record_id) IN (
  SELECT t.term, t.record_id
  FROM memory_records AS r
  JOIN memory_terms AS t ON t.record_id = r.id
  WHERE r.scope = :scope
  LIMIT :limit
);
