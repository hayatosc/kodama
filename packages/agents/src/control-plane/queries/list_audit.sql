WITH input AS (
  SELECT
    :targetId::nullable(text) AS targetId,
    :action::nullable(text) AS action,
    :source::nullable(text) AS source,
    :fromAt::nullable(int) AS fromAt,
    :toAt::nullable(int) AS toAt,
    :search::nullable(text) AS search,
    :before::nullable(int) AS before
)
SELECT
  l.seq,
  l.op_id AS opId,
  l.at,
  l.source,
  l.action,
  l.target_kind AS targetKind,
  l.target_id AS targetId,
  l.detail_json AS detailJson
FROM audit_log l
CROSS JOIN input
WHERE (input.targetId IS NULL OR l.target_id = input.targetId)
  AND (input.action IS NULL OR l.action = input.action)
  AND (input.source IS NULL OR l.source = input.source)
  AND (input.fromAt IS NULL OR l.at >= input.fromAt)
  AND (input.toAt IS NULL OR l.at < input.toAt)
  AND (
    input.search IS NULL
    OR instr(lower(l.action), lower(input.search)) > 0
    OR instr(lower(l.target_id), lower(input.search)) > 0
    OR instr(lower(l.detail_json), lower(input.search)) > 0
    OR instr(lower(l.op_id), lower(input.search)) > 0
  )
  AND (input.before IS NULL OR l.seq < input.before)
ORDER BY l.seq DESC
LIMIT :limit;
