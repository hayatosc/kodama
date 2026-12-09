WITH candidate AS (
  SELECT status, updated_at, last_used_at FROM skills
  WHERE agent_id = :agentId AND name = :name AND revision = :revision
), input AS (SELECT :before::int AS before_at)
INSERT INTO skill_curation_fence (stale, revision_matches)
SELECT 1, 0 WHERE NOT EXISTS (SELECT 1 FROM candidate)
UNION ALL
SELECT 0, 1 FROM candidate CROSS JOIN input
WHERE status != 'active' OR updated_at >= before_at OR last_used_at >= before_at;
