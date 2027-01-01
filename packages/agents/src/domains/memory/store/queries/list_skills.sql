SELECT
  name,
  description,
  status,
  revision
FROM skills
WHERE agent_id = :agentId AND name > :cursor
ORDER BY name ASC
LIMIT :limit;
