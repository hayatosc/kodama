WITH input AS (SELECT :status::text AS status)
UPDATE agents
SET object_status = (SELECT status FROM input)
WHERE agent_id = :agentId
  AND updated_at = :updatedAt
  AND status = (SELECT status FROM input);
