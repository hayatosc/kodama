INSERT INTO usage_ingestion (agent_id, updated_at)
SELECT agent_id, 0
FROM agents
WHERE agent_id = :agentId AND status != 'deleted'
UNION ALL
SELECT 'work:' || work_id, 0
FROM works
WHERE 'work:' || work_id = :agentId
ON CONFLICT (agent_id) DO NOTHING;
