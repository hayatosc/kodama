UPDATE kodama_workspace_extraction
SET enqueued_through = :through, flush_after = 0
WHERE workspace_id = :workspaceId AND enqueued_through < :through;
