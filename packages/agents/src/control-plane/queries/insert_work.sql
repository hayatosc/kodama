INSERT INTO works (work_id, workspace_id, source_agent_id, source_message_id, source_request_id, assignee_agent_id, title, context, source_content, workspace_revision, member_generation, input_ids_json, allowed_tools_json, status, revision, created_at, updated_at)
SELECT :workId, :workspaceId, :sourceAgentId, :sourceMessageId, :sourceRequestId, :assigneeAgentId, :title, :context, :sourceContent, :workspaceRevision, :memberGeneration, :inputIdsJson, :allowedToolsJson, 'queued', 1, :createdAt, :updatedAt
WHERE EXISTS (SELECT 1 FROM agents WHERE agent_id = :assigneeAgentId AND status = 'active')
ON CONFLICT(workspace_id, source_request_id) DO NOTHING;
