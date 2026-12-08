UPDATE mcp_oauth_transactions
SET status = :status
WHERE transaction_id = :transactionId
  AND status = 'pending'
  -- Also fence time spent waiting for D1 after the caller sampled its clock.
  AND expires_at > max(:now::int, round(unixepoch('subsec') * 1000));
