SELECT
  tx.transaction_id AS transactionId,
  tx.server_id AS serverId,
  tx.request_id AS requestId,
  credential.credential_id AS credentialId,
  credential.expires_at AS expiresAt
FROM mcp_oauth_transactions AS tx
JOIN credentials AS credential ON credential.credential_id = tx.credential_id
WHERE tx.transaction_id = :transactionId AND tx.status = 'completed';
