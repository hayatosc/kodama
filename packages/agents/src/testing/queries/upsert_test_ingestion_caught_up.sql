INSERT INTO usage_ingestion (agent_id, last_seq, updated_at, caught_up)
SELECT agent_id, 0, :at::int, 1 FROM agents WHERE status != 'deleted'
ON CONFLICT (agent_id) DO UPDATE SET updated_at = excluded.updated_at, caught_up = 1;
