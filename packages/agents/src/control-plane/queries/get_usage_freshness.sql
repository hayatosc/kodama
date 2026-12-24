SELECT
  COUNT(*) AS sources,
  COALESCE(
    SUM(
      CASE
        WHEN updated_at IS NULL OR updated_at < :staleBefore OR caught_up = 0 THEN 1
        ELSE 0
      END
    ),
    0
  ) AS pendingSources,
  MIN(updated_at) AS oldestCheckedAt
FROM (
  SELECT i.updated_at AS updated_at, i.caught_up AS caught_up
  FROM agents a
  LEFT JOIN usage_ingestion i ON a.agent_id = i.agent_id
  WHERE a.status != 'deleted'
  UNION ALL
  SELECT i.updated_at AS updated_at, i.caught_up AS caught_up
  FROM works w
  JOIN agents a ON a.agent_id = w.assignee_agent_id
  LEFT JOIN usage_ingestion i ON i.agent_id = 'work:' || w.work_id
  WHERE a.status != 'deleted'
);
