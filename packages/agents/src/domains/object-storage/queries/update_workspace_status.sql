UPDATE kodama_workspace
SET status = :status,
    archived_at = :archivedAt,
    updated_at = :updatedAt,
    revision = revision + 1,
    projection_pending_revision = revision + 1
WHERE id = 1;
