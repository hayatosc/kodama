UPDATE agents
SET purge_state = :purgeState
WHERE agent_id = :agentId;
