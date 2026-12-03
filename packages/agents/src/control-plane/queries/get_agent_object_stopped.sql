SELECT object_stopped_at AS objectStoppedAt
FROM agents
WHERE agent_id = :agentId;
