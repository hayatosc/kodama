UPDATE kodama_workspace_extraction
SET pending_through = MAX(pending_through, :through)
WHERE workspace_id = :workspaceId AND pending_through > enqueued_through
RETURNING
  pending_through AS pendingThrough,
  enqueued_through AS enqueuedThrough,
  flush_after AS flushAfter;
