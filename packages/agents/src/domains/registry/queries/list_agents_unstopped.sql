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
WHERE status = 'deleting'
  AND object_stopped_at IS NULL
  AND purge_state IN ('management', 'memory', 'archive')
ORDER BY COALESCE(stop_attempted_at, 0) ASC, updated_at ASC, agent_id ASC
LIMIT :limit;
