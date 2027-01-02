DELETE FROM subscription_logins
WHERE request_id = :requestId AND claim_id = :claimId AND sealed_credential IS NULL
  AND posted_at IS NULL AND abandoned_at IS NULL /*file='delete_subscription_login_claim.sql'*/;
