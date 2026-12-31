UPDATE kodama_workspace
SET revision = revision + 1,
    projection_pending_revision = revision + 1
WHERE id = 1
RETURNING revision;
