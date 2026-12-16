UPDATE subscription_logins
SET sealed_credential = :sealedCredential
WHERE request_id = :requestId AND claim_id = :claimId AND sealed_credential IS NULL
  AND abandoned_at IS NULL
RETURNING request_id AS requestId;
