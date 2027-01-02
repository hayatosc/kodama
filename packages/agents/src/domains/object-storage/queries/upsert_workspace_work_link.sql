INSERT INTO workspace_work_links (work_id, workspace_id, assignee_agent_id, member_generation, title, status, revision, updated_at)
VALUES (:workId, :workspaceId, :assigneeAgentId, :memberGeneration, :title, :status, :revision, :updatedAt)
ON CONFLICT(work_id) DO UPDATE SET
  assignee_agent_id = excluded.assignee_agent_id,
  member_generation = excluded.member_generation,
  title = excluded.title,
  status = excluded.status,
  revision = excluded.revision,
  updated_at = excluded.updated_at
WHERE excluded.revision > workspace_work_links.revision
  AND workspace_work_links.workspace_id = excluded.workspace_id
RETURNING work_id AS workId;
