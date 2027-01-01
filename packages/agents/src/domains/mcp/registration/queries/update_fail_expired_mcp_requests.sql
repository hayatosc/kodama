WITH clock AS (SELECT CAST(:now AS INTEGER) AS ts)
UPDATE mcp_requests AS request
SET status = 'failed'
WHERE request.status IN ('awaiting_endpoint', 'registered_unverified', 'awaiting_owner_auth')
  AND (request.expires_at < (SELECT ts FROM clock) OR (request.status = 'awaiting_owner_auth' AND EXISTS (
    SELECT 1 FROM mcp_oauth_transactions AS tx
    WHERE tx.request_id = request.request_id AND tx.server_id = request.server_id
      AND tx.server_revision = request.server_revision AND tx.status IN ('denied', 'reauth_required')
  )))
  AND (request.status != 'awaiting_owner_auth' OR NOT EXISTS (
    SELECT 1 FROM mcp_oauth_transactions AS tx
    WHERE tx.request_id = request.request_id AND tx.server_id = request.server_id
      AND tx.server_revision = request.server_revision
      AND ((tx.status = 'completed' AND tx.credential_id IS NOT NULL AND tx.credential_id != '')
        OR (tx.status IN ('pending', 'exchanging') AND tx.expires_at > (SELECT ts FROM clock)))
  ));
