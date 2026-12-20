SELECT COUNT(*) AS value
FROM kodama_notifications
WHERE read_at IS NULL AND delivery_state = 'dispatched' AND expires_at > :now;
