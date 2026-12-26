WITH active_works AS (
  SELECT w.work_id
  FROM works w
  JOIN agents a ON a.agent_id = w.assignee_agent_id
  WHERE a.status != 'deleted'
),
work_cycle AS (
  SELECT CASE WHEN COUNT(*) <= 20 THEN 0 ELSE (COUNT(*) - 1) / 20 END AS days FROM active_works
)
SELECT
  COUNT(*) AS sources,
  COALESCE(
    SUM(
      CASE
        WHEN updated_at IS NULL OR updated_at < stale_before OR caught_up = 0 THEN 1
        ELSE 0
      END
    ),
    0
  ) AS pendingSources,
  MIN(updated_at) AS oldestCheckedAt
FROM (
  SELECT i.updated_at AS updated_at, i.caught_up AS caught_up, :staleBefore AS stale_before
  FROM agents a
  LEFT JOIN usage_ingestion i ON a.agent_id = i.agent_id
  WHERE a.status != 'deleted'
  UNION ALL
  SELECT i.updated_at AS updated_at, i.caught_up AS caught_up,
    CAST(:staleBefore AS INTEGER) - CAST((SELECT days FROM work_cycle) * 86400000 AS INTEGER) AS stale_before
  FROM active_works w
  LEFT JOIN usage_ingestion i ON i.agent_id = 'work:' || w.work_id
);
