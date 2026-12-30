UPDATE kodama_artifacts
SET deleted_at = :now, expires_at = MIN(expires_at, :until)
WHERE id = :id AND state = 'ready' AND deleted_at IS NULL;
