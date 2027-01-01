UPDATE skills
SET use_count = use_count + 1,
    last_used_at = (
      SELECT MAX(used_at) FROM (SELECT last_used_at AS used_at UNION ALL SELECT :lastUsedAt::int)
    )
WHERE agent_id = :agentId AND name = :name AND status = 'active'
RETURNING body;
