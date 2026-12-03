WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < :count::int)
INSERT INTO revision_claims (target, target_id, revision, op_id, claimed_at)
SELECT :target::text, :targetId::text, i, 'fixture-' || i, 0
FROM n;
