DELETE FROM memory_ledger
WHERE seq IN (
  SELECT l.seq
  FROM memory_records AS r
  JOIN memory_ledger AS l ON l.target = 'record' AND l.target_id = r.id
  WHERE r.scope = :scope
  LIMIT :limit
);
