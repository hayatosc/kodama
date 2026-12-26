UPDATE agents
SET display_name = :displayName,
    updated_at = MAX(:updatedAt::int, updated_at + 1)
WHERE agent_id = :agentId;
