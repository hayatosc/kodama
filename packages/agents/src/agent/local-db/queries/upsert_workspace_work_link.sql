INSERT INTO workspace_work_links (work_id, workspace_id, assignee_agent_id, title, status, revision, updated_at)
VALUES (:workId, :workspaceId, :assigneeAgentId, :title, :status, :revision, :updatedAt)
ON CONFLICT(work_id) DO UPDATE SET
  assignee_agent_id = excluded.assignee_agent_id,
  title = excluded.title,
  status = excluded.status,
  revision = excluded.revision,
  updated_at = excluded.updated_at
WHERE excluded.revision > workspace_work_links.revision
  AND workspace_work_links.workspace_id = excluded.workspace_id;
