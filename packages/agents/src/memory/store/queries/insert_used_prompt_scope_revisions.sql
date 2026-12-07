-- Prompt budgets and override visibility vary by reader; any changed prompt recency can reorder a scope.
WITH input AS (SELECT :usedAt::int AS used_at)
INSERT INTO scope_revisions (scope, revision, updated_at)
SELECT DISTINCT scope, :revision::int, input.used_at
FROM memory_records
CROSS JOIN input
WHERE id IN (SELECT CAST(value AS TEXT) FROM json_each(:idsJson::text))
  AND kind IN ('fact', 'instruction') AND status = 'active'
  AND (last_used_at IS NULL OR last_used_at < input.used_at)
ON CONFLICT (scope) DO UPDATE SET revision = excluded.revision, updated_at = excluded.updated_at;
