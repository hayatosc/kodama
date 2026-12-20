WITH head AS (
  SELECT CASE WHEN source = 'approval' THEN json_extract(payload_json, '$.inputs') END AS inputs
  FROM kodama_event_inbox
  WHERE state = 'queued' AND next_retry_at <= :now
  ORDER BY created_at ASC, id ASC
  LIMIT 1
)
SELECT
  id,
  request_id AS requestId,
  source,
  session_mode AS sessionMode,
  when_busy AS whenBusy,
  payload_json AS payloadJson,
  state,
  batch_request_id AS batchRequestId,
  submission_id AS submissionId,
  attempts,
  next_retry_at AS nextRetryAt,
  created_at AS createdAt,
  settled_at AS settledAt
FROM kodama_event_inbox, head
WHERE state = 'queued' AND next_retry_at <= :now
  AND (head.inputs IS NULL OR (source = 'approval' AND json_extract(payload_json, '$.inputs') = head.inputs))
ORDER BY created_at ASC, id ASC
LIMIT CASE WHEN (SELECT inputs FROM head) IS NULL THEN :limit ELSE -1 END;
