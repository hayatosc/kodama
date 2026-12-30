SELECT
  id,
  filename,
  media_type AS mediaType,
  size,
  storage_key AS storageKey,
  state,
  source_task AS sourceTask,
  created_at AS createdAt,
  expires_at AS expiresAt,
  deleted_at AS deletedAt
FROM kodama_artifacts
WHERE id = :id;
