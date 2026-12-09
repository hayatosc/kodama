SELECT tx.credential_id AS credentialId, request.request_id AS requestId
FROM mcp_oauth_transactions AS tx
JOIN mcp_requests AS request ON request.request_id = tx.request_id
  AND request.server_id = tx.server_id AND request.server_revision = tx.server_revision
WHERE request.status = 'awaiting_owner_auth' AND tx.status = 'completed'
  AND tx.credential_id IS NOT NULL AND tx.credential_id != ''
ORDER BY tx.created_at, tx.transaction_id
LIMIT 100;
