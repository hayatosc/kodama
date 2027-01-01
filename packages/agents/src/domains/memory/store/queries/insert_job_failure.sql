WITH input AS (SELECT :jobId::text AS job, :opId::text AS op)
INSERT INTO memory_ledger (at, run_id, op_id, actor, action, target, target_id, detail_json)
SELECT :at::int, job, op, 'memory-agent', 'job_failed', 'record', job, :detailJson::text
FROM input
WHERE NOT EXISTS (
  SELECT 1 FROM memory_ledger
  WHERE target = 'record' AND target_id = input.job AND action = 'job_failed' AND op_id = input.op
);
