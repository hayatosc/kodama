INSERT INTO workspace_files (
  file_id, workspace_id, request_id, source_kind, payload_hash, author_agent_id, source_work_id,
  source_message_id, filename, media_type, size, storage_key, state, ever_ready, created_at, updated_at, expires_at
) VALUES (
  :fileId, :workspaceId, :requestId, :sourceKind, :payloadHash, :authorAgentId, :sourceWorkId,
  :sourceMessageId, :filename, :mediaType, :size, :storageKey, :state, :everReady, :createdAt, :updatedAt, :expiresAt
);
