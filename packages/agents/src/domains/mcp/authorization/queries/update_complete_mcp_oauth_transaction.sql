UPDATE mcp_oauth_transactions
SET
  status = 'completed',
  credential_id = :credentialId
WHERE transaction_id = :transactionId AND status = 'exchanging'
  AND EXISTS (
    SELECT 1 FROM mcp_servers AS server
    WHERE server.server_id = mcp_oauth_transactions.server_id
      AND server.revision = mcp_oauth_transactions.server_revision
  );
