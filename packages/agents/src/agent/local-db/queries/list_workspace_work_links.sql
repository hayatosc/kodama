SELECT work_id AS workId, workspace_id AS workspaceId, assignee_agent_id AS assigneeAgentId, member_generation AS memberGeneration, title, status, revision, updated_at AS updatedAt
FROM workspace_work_links WHERE workspace_id = :workspaceId ORDER BY updated_at DESC, work_id DESC;
