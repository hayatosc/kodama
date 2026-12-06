WITH input AS (SELECT :runId::text AS run, :opId::text AS op)
INSERT INTO memory_ledger (at, run_id, op_id, actor, action, target, target_id, detail_json)
SELECT :at::int, run, op, :actor::text, 'conflict', :target::text, :targetId::text, :detailJson::text
FROM input
WHERE NOT EXISTS (
  SELECT 1 FROM memory_ledger WHERE run_id = input.run AND action = 'conflict' AND op_id = input.op
);
