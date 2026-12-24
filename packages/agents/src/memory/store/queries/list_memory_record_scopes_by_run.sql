SELECT DISTINCT scope
FROM (
  SELECT scope
  FROM memory_records
  WHERE run_id = :runId
  UNION
  SELECT mr.scope AS scope
  FROM memory_ledger AS ml
  INNER JOIN memory_records AS mr ON mr.id = ml.target_id
  WHERE ml.run_id = :runId AND ml.action = 'invalidate' AND ml.target = 'record'
);
