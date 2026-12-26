SELECT agent_id AS agentId, updated_at AS updatedAt, generation
FROM main_agent
WHERE singleton = 1;
