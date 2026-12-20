SELECT
  id,
  state,
  retry_at AS retryAt
FROM kodama_contact_requests
WHERE (state IN ('dispatching', 'submitted') OR retry_at > 0)
  AND retry_at <= :now
ORDER BY retry_at ASC, id ASC
LIMIT :limit;
