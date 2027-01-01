SELECT agent_id AS agentId, status
FROM agents
WHERE agent_id IN (SELECT CAST(value AS TEXT) FROM json_each(:idsJson::text));
