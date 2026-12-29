SELECT file_id AS fileId, workspace_id AS workspaceId, request_id AS requestId, source_kind AS sourceKind,
  payload_hash AS payloadHash, author_agent_id AS authorAgentId, source_work_id AS sourceWorkId,
  source_message_id AS sourceMessageId, filename, media_type AS mediaType, size,
  storage_key AS storageKey, state, ever_ready AS everReady, created_at AS createdAt, updated_at AS updatedAt,
  expires_at AS expiresAt
FROM workspace_files
WHERE workspace_id = :workspaceId AND source_work_id = :sourceWorkId
  AND state = 'ready' AND expires_at > :now
ORDER BY created_at DESC, file_id DESC LIMIT :limit;
