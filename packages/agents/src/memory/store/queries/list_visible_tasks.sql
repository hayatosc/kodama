SELECT slug, title, status, summary, updated_at AS updatedAt
FROM task_progress
WHERE agent_id = :agentId
  AND (status IN ('in_progress', 'blocked') OR (:includeCompleted::integer = 1 AND status = 'completed'))
ORDER BY status = 'completed', updated_at DESC, slug DESC
LIMIT :limit;
