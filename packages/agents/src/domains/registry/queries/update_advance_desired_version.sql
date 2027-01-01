UPDATE agents
SET current_version = :version, updated_at = MAX(:updatedAt::int, updated_at + 1)
WHERE agent_id = :agentId AND current_version = :expected;
