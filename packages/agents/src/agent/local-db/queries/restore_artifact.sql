UPDATE kodama_artifacts
SET deleted_at = NULL, expires_at = created_at + :retention
WHERE id = :id AND state = 'ready' AND deleted_at IS NOT NULL AND expires_at > :now;
