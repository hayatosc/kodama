SELECT
  pending_through AS pendingThrough,
  enqueued_through AS enqueuedThrough,
  flush_after AS flushAfter
FROM kodama_workspace_extraction
WHERE workspace_id = :workspaceId;
