SELECT
  agent_id AS agentId,
  position,
  added_at AS addedAt
FROM kodama_workspace_members
ORDER BY position ASC, agent_id ASC;
