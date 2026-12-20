UPDATE kodama_notifications
SET read_at = :now
WHERE read_at IS NULL AND delivery_state = 'dispatched' AND expires_at > :now;
