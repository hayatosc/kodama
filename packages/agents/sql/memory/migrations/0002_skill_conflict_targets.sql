-- Old skill precondition failures used the default record target. `no_skill` is
-- specific to skill_write. Other positive evidence: an applied replay of the same
-- skill operation, or the exact op ID assigned by daily skill curation.
-- A model-supplied missing record ID can look like a skill key, so shape alone is not proof.
UPDATE memory_ledger
SET target = 'skill'
WHERE target = 'record' AND action = 'conflict'
  AND instr(target_id, '/') > 1
  AND length(substr(target_id, instr(target_id, '/') + 1)) BETWEEN 1 AND 64
  AND substr(target_id, instr(target_id, '/') + 1) NOT GLOB '*[^a-z0-9-]*'
  AND (
    (actor = 'memory-agent' AND detail_json = '{"reason":"no_skill"}')
    OR (
      actor = 'memory-agent' AND detail_json = '{"reason":"target_changed"}'
      AND EXISTS (
        SELECT 1 FROM memory_ops AS o
        WHERE o.op_id = memory_ledger.op_id AND o.job_id = memory_ledger.run_id
          AND o.op IN ('skill_write', 'skill_active', 'skill_archived')
          AND json_extract(o.result_json, '$.status') = 'applied'
          AND json_extract(o.result_json, '$.recordId') = memory_ledger.target_id
      )
    )
    OR (
      actor = 'consolidation' AND detail_json = '{"reason":"target_changed"}'
      AND op_id = 'curate:' || target_id || '@' || CAST(substr(op_id, instr(op_id, '@') + 1) AS INTEGER)
      AND CAST(substr(op_id, instr(op_id, '@') + 1) AS INTEGER) > 0
    )
  );
