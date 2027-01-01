UPDATE agents
SET display_name = COALESCE(:displayName::nullable(text), display_name),
    slug = CASE WHEN :updateSlug = 1 THEN :slug::nullable(text) ELSE slug END,
    updated_at = MAX(:updatedAt::int, updated_at + 1)
WHERE agent_id = :agentId;
