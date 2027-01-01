SELECT agent_id AS agentId, purge_state AS purgeState, purge_after AS purgeAfter
FROM agents
WHERE status = 'deleting' AND purge_after <= :before AND agent_id > :cursor
ORDER BY agent_id ASC
LIMIT :limit;
