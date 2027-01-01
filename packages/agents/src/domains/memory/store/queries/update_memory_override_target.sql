UPDATE memory_records
SET overrides = :newId, updated_at = :updatedAt
WHERE overrides = :oldId AND status = 'active';
