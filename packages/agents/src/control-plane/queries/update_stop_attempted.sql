UPDATE agents
SET stop_attempted_at = :at
WHERE agent_id = :agentId AND status = 'deleting';
