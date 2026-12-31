SELECT filename, deleted_at AS deletedAt
FROM kodama_artifacts
WHERE id = :id AND state = 'ready' AND expires_at > :now;
