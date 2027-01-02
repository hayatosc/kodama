SELECT
  agent_id AS agentId,
  object_name AS objectName,
  kind,
  display_name AS displayName,
  slug,
  avatar_json AS avatarJson,
  status,
  purge_state AS purgeState,
  purge_after AS purgeAfter,
  current_version AS currentVersion,
  applied_version AS appliedVersion,
  created_at AS createdAt,
  updated_at AS updatedAt
FROM agents
WHERE agent_id <= :cursor
  AND status <> 'deleted'
  AND (purge_state IS NULL OR purge_state NOT IN ('object', 'done'))
ORDER BY agent_id ASC
LIMIT :limit;
