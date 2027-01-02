SELECT
  transaction_id AS transactionId,
  verifier_id AS verifierId
FROM mcp_oauth_transactions
WHERE (status IN ('pending', 'exchanging') AND expires_at < :now)
   OR (status = 'denied' AND EXISTS (
     SELECT 1 FROM credentials WHERE credential_id = verifier_id AND status = 'active'
   ))
LIMIT 100;
