UPDATE agents
SET avatar_json = :avatarJson::nullable(text),
    updated_at = MAX(:updatedAt::int, updated_at + 1)
WHERE agent_id = :agentId;
