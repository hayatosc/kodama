UPDATE kodama_workspace
SET name = :name,
    instructions = :instructions,
    updated_at = :updatedAt,
    revision = revision + 1,
    projection_pending_revision = revision + 1
WHERE id = 1;
