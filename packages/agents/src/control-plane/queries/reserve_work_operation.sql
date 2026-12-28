INSERT OR IGNORE INTO work_operations (work_id, request_id, action, payload_hash, result_json, created_at)
VALUES (:workId, :requestId, :action, :payloadHash, '', :createdAt);
