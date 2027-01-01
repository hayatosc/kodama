UPDATE subscription_logins
SET exchange_started_at = :startedAt
WHERE request_id = :requestId AND claim_id = :claimId AND exchange_started_at IS NULL
RETURNING request_id AS requestId /*file='update_subscription_login_exchange.sql'*/;
