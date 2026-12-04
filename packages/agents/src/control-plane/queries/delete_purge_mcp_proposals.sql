WITH input AS (
  SELECT :agentId::text AS agent_id
)
DELETE FROM mcp_proposals
WHERE source_agent_id = (SELECT agent_id FROM input) OR agent_id = (SELECT agent_id FROM input);
