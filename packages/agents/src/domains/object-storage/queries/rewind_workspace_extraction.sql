UPDATE kodama_workspace_extraction
SET enqueued_through = 0
WHERE workspace_id = :workspaceId;
