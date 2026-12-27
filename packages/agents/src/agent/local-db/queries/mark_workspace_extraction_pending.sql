INSERT INTO kodama_workspace_extraction (
  workspace_id,
  pending_through,
  enqueued_through,
  flush_after
)
VALUES (:workspaceId, :through, 0, :flushAfter)
ON CONFLICT(workspace_id) DO UPDATE SET
  pending_through = MAX(pending_through, excluded.pending_through),
  flush_after = MAX(flush_after, excluded.flush_after)
RETURNING
  pending_through AS pendingThrough,
  enqueued_through AS enqueuedThrough,
  flush_after AS flushAfter;
