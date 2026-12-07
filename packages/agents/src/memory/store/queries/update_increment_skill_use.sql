UPDATE skills
SET use_count = use_count + 1, last_used_at = :lastUsedAt
WHERE agent_id = :agentId AND name = :name AND status = 'active'
RETURNING body;
