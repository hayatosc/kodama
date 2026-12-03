WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < :count::int)
INSERT INTO skills (agent_id, name, description, body, evidence, created_at, updated_at)
SELECT :agentId::text, 'skill-' || i, 'Fixture', 'Body', '[]', 0, 0
FROM n;
