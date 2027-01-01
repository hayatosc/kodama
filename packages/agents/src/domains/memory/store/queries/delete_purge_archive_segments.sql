DELETE FROM archive_segments
WHERE id IN (
  SELECT id FROM archive_segments WHERE agent_id = :agentId LIMIT :limit
);
