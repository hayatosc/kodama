UPDATE subscription_logins
SET posted_at = :postedAt
WHERE request_id = :requestId AND claim_id = :claimId AND exchange_started_at IS NOT NULL
  AND posted_at IS NULL AND sealed_credential IS NULL AND abandoned_at IS NULL
RETURNING request_id AS requestId;
