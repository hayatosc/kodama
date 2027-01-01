SELECT
  a.agent_id AS agentId,
  a.object_name AS objectName,
  a.kind,
  a.display_name AS displayName,
  a.slug,
  a.avatar_json AS avatarJson,
  a.status,
  a.purge_state AS purgeState,
  a.purge_after AS purgeAfter,
  a.current_version AS currentVersion,
  a.applied_version AS appliedVersion,
  a.created_at AS createdAt,
  a.updated_at AS updatedAt
FROM agents a
WHERE a.agent_id IN (SELECT value FROM json_each(:agentIdsJson))
ORDER BY a.created_at DESC, a.agent_id DESC;
