SELECT
  agent_id AS agentId,
  position,
  participation,
  generation,
  added_at AS addedAt
FROM kodama_workspace_members
ORDER BY position ASC, agent_id ASC;
