SELECT
  local.id,
  local.revision,
  local.scope,
  local.source_agent_id AS sourceAgentId,
  shared.id AS sharedId,
  shared.scope AS sharedScope
FROM memory_records AS local
JOIN memory_records AS shared ON shared.id = local.overrides
WHERE local.status = 'active' AND shared.status = 'active' AND shared.required = 1
  AND local.scope GLOB 'agent:*' AND shared.scope GLOB 'shared:*'
  AND local.id > :after
ORDER BY local.id
LIMIT :limit;
