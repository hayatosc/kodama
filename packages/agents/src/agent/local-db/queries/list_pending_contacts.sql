SELECT
  id,
  state,
  created_at AS createdAt
FROM kodama_contact_requests
WHERE state IN ('dispatching', 'submitted')
ORDER BY retry_at ASC, id ASC
LIMIT 100;
