UPDATE kodama_event_inbox
SET next_retry_at = MAX(
  :now,
  COALESCE((
    SELECT MAX(next_retry_at) FROM kodama_event_inbox
    WHERE source = 'approval' AND state = 'queued' AND attempts > 0 AND batch_request_id IS NULL
      AND json_extract(payload_json, '$.inputs') = CAST(:inputs AS TEXT)
  ), :now),
  CASE
    WHEN json_extract(payload_json, '$.workThread') = 1 THEN :now
    ELSE COALESCE((
      SELECT MIN(expires_at) - 60000 FROM kodama_deferred_calls
      WHERE input_entries = CAST(:inputs AS TEXT) AND state IN ('pending', 'approved')
      HAVING SUM(state = 'pending') > 0
    ), :now)
  END
)
WHERE source = 'approval' AND state = 'queued' AND batch_request_id IS NULL
  AND json_extract(payload_json, '$.inputs') = CAST(:inputs AS TEXT);
