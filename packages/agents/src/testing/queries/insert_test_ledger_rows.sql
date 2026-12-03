WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < :count::int)
INSERT INTO memory_ledger (at, run_id, actor, action, target, target_id)
SELECT 0, 'fixture', 'system', 'fixture', :target::text, :targetId::text
FROM n;
