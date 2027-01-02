WITH input AS (SELECT :jobId::text AS job)
SELECT CASE
  WHEN EXISTS (
    SELECT 1 FROM memory_ops WHERE job_id = input.job AND json_extract(result_json, '$.status') = 'applied'
  ) THEN 'persisted'
  WHEN EXISTS (
    SELECT 1 FROM memory_ledger WHERE run_id = input.job AND action = 'conflict'
  ) THEN 'conflict'
  ELSE 'declined'
END AS outcome
FROM input;
