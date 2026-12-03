INSERT INTO usage_ingestion (agent_id, updated_at)
SELECT agent_id, 0
FROM agents
WHERE agent_id = :agentId AND status != 'deleted'
ON CONFLICT (agent_id) DO NOTHING;
