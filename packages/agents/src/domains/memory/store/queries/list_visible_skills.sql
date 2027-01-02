SELECT name, description
FROM skills
WHERE agent_id = :agentId AND status = 'active'
ORDER BY MAX(updated_at, COALESCE(last_used_at, updated_at)) DESC, name ASC
LIMIT :limit;
