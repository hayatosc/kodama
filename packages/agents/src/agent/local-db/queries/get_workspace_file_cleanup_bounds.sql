SELECT
  (SELECT MIN(expires_at) FROM workspace_files WHERE state = 'ready') AS readyAt,
  (SELECT MIN(expires_at) FROM workspace_files WHERE state = 'deleted') AS deletedAt,
  (SELECT MIN(created_at) FROM workspace_files WHERE state = 'uploading') AS uploadingAt,
  (SELECT COUNT(*) FROM workspace_files WHERE state = 'deleting') AS deletingCount;
