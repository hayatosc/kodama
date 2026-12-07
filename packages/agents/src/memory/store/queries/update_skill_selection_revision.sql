-- Only the used skill can cross the cutoff. Compare it with the last visible *other* skill,
-- using the same recency and name tie-break as list_visible_skills.sql.
WITH input AS (
  SELECT :name::text AS used_name, :lastUsedAt::int AS used_at
), active AS (
  SELECT name, MAX(updated_at, COALESCE(last_used_at, updated_at)) AS recency, updated_at
  FROM skills WHERE agent_id = :agentId AND status = 'active'
), cutoff AS (
  SELECT name, recency FROM active, input WHERE name != used_name
  ORDER BY recency DESC, name LIMIT 1 OFFSET :cutoffOffset::int
)
UPDATE scope_revisions SET revision = :revision, updated_at = (SELECT used_at FROM input)
WHERE scope = :scope AND EXISTS (
  SELECT 1 FROM active AS used, cutoff, input
  WHERE used.name = used_name AND
    ((-used.recency, used.name) < (-cutoff.recency, cutoff.name)) !=
    ((-MAX(used.updated_at, used_at), used.name) < (-cutoff.recency, cutoff.name))
);
