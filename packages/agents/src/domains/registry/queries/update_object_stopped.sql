UPDATE agents
SET object_stopped_at = :at
WHERE agent_id = :agentId AND status = 'deleting';
