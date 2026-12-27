WITH input AS (
  SELECT
    :kind::nullable(text) AS filter_kind,
    :before::nullable(text) AS before_id
)
SELECT
  m.id,
  m.kind,
  m.content,
  m.origin,
  m.source_kind AS sourceKind,
  m.source_meta_json AS sourceMetaJson,
  m.source_agent_id AS sourceAgentId,
  m.pinned,
  m.importance,
  m.observed_at AS observedAt,
  m.created_at AS createdAt
FROM memory_records AS m
CROSS JOIN input
LEFT JOIN memory_records AS c ON c.id = input.before_id
WHERE m.scope IN (SELECT CAST(value AS TEXT) FROM json_each(:scopesJson::text))
  AND m.status = 'active'
  AND (input.filter_kind IS NULL OR m.kind = input.filter_kind)
  AND (
    input.before_id IS NULL
    OR m.created_at < c.created_at
    OR (m.created_at = c.created_at AND m.id < c.id)
  )
ORDER BY m.created_at DESC, m.id DESC
LIMIT :limit::int;
