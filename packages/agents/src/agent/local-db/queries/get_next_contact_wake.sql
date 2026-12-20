SELECT MIN(due) AS at
FROM (
  SELECT MIN(retry_at) AS due
  FROM kodama_contact_requests
  WHERE state IN ('dispatching', 'submitted') OR retry_at > 0
  UNION ALL
  SELECT MIN(expires_at) AS due
  FROM kodama_contact_requests
  WHERE retry_at = 0 AND result IS NOT NULL
  UNION ALL
  SELECT MIN(expires_at) AS due
  FROM kodama_contact_receipts
  WHERE result IS NOT NULL
);
