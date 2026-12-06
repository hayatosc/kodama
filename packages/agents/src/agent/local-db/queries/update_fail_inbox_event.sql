UPDATE kodama_event_inbox
SET state = 'failed',
    batch_request_id = CASE WHEN :uncertain::integer = 1 THEN batch_request_id ELSE NULL END,
    attempts = :attempts, settled_at = :settledAt
WHERE id = :id;
