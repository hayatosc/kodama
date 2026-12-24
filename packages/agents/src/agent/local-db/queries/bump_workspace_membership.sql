UPDATE kodama_workspace
SET membership_generation = membership_generation + 1,
    updated_at = :updatedAt,
    revision = revision + 1,
    projection_pending_revision = revision + 1
WHERE id = 1
RETURNING membership_generation AS membershipGeneration;
