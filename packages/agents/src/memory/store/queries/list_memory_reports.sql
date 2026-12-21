SELECT
  date(at / 1000, 'unixepoch', '+9 hours') AS day,
  COUNT(*) FILTER (WHERE action = 'write') AS added,
  COUNT(*) FILTER (WHERE action = 'supersede') AS updated,
  COUNT(*) FILTER (WHERE action = 'invalidate') AS invalidated,
  COUNT(*) FILTER (WHERE action = 'adjust_importance') AS reprioritized,
  COUNT(*) FILTER (WHERE action IN ('skill_write', 'skill_archived', 'skill_active')) AS skills,
  COUNT(*) FILTER (WHERE action IN ('task_write', 'task_archived')) AS tasks
FROM memory_ledger
WHERE actor IN ('memory-agent', 'consolidation')
  AND action IN ('write', 'supersede', 'invalidate', 'adjust_importance', 'skill_write', 'skill_archived', 'skill_active', 'task_write', 'task_archived')
GROUP BY day
ORDER BY day DESC
LIMIT 30;
