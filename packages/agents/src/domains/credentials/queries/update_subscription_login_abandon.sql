UPDATE subscription_logins
SET abandoned_at = :at::int
WHERE request_id = :requestId AND claim_id = :claimId AND sealed_credential IS NULL;
