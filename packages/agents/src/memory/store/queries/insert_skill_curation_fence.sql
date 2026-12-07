WITH input AS (SELECT :before::int AS before_at)
INSERT INTO skill_curation_fence (stale)
SELECT 0 WHERE NOT EXISTS (
  SELECT 1 FROM skills AS s CROSS JOIN input
  WHERE s.agent_id = :agentId AND s.name = :name AND s.revision = :revision
    AND s.status = 'active' AND s.updated_at < input.before_at
    AND (s.last_used_at IS NULL OR s.last_used_at < input.before_at)
);
