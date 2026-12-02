SELECT agentId
FROM (
  SELECT substr(scope, 7) AS agentId FROM memory_records WHERE scope LIKE 'agent:%'
  UNION
  SELECT agent_id AS agentId FROM skills
  UNION
  SELECT agent_id AS agentId FROM task_progress
  UNION
  SELECT agent_id AS agentId FROM extraction_checkpoints
  UNION
  SELECT agent_id AS agentId FROM archive_segments
)
WHERE agentId > :cursor
ORDER BY agentId ASC
LIMIT :limit;
