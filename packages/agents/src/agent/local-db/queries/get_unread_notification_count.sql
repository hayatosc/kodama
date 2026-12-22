SELECT
  COUNT(*) AS value,
  (SELECT COUNT(*) FROM kodama_deferred_calls WHERE state = 'pending' AND expires_at > :now) AS pending
FROM kodama_notifications
WHERE read_at IS NULL AND delivery_state = 'dispatched' AND expires_at > :now;
