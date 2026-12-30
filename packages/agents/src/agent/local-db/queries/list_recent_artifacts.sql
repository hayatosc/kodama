SELECT
  a.id,
  a.filename
FROM kodama_artifacts AS a
WHERE a.state = 'ready'
  AND a.expires_at > :now
  AND a.deleted_at IS NULL
ORDER BY a.created_at DESC, a.id DESC
LIMIT :limit;
