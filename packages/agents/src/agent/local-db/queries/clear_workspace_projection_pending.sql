UPDATE kodama_workspace
SET projection_pending_revision = 0
WHERE id = 1 AND projection_pending_revision <= :revision;
