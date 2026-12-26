INSERT INTO usage_ingestion (agent_id, updated_at)
SELECT agent_id, 0
FROM agents
WHERE agent_id = :agentId AND status != 'deleted'
UNION ALL
SELECT :agentId, 0
FROM works
WHERE :agentId LIKE 'work:%' AND work_id = substr(:agentId, 6)
ON CONFLICT (agent_id) DO NOTHING;
