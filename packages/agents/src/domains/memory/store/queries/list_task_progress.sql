WITH input AS (
  SELECT :before::nullable(int) AS before_at, :cursor::text AS cursor_slug
)
SELECT
  slug,
  title,
  status,
  summary,
  revision,
  updated_at AS updatedAt
FROM task_progress
CROSS JOIN input
WHERE agent_id = :agentId
  AND (:includeArchived::integer = 1 OR status != 'archived')
  AND (input.before_at IS NULL OR (updated_at, slug) < (input.before_at, input.cursor_slug))
ORDER BY updated_at DESC, slug DESC
LIMIT :limit;
