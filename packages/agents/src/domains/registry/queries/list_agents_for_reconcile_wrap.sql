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
WHERE (
    current_version != applied_version
    OR status IN ('provisioning', 'pausing')
    OR (kind = 'working' AND status IN ('active', 'paused', 'archived') AND object_status IS NOT status)
  )
  AND status NOT IN ('deleting', 'deleted')
  AND agent_id <= :cursor
ORDER BY agent_id ASC
LIMIT :limit;
