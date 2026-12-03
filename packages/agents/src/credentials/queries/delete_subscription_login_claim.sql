DELETE FROM subscription_logins
WHERE request_id = :requestId AND sealed_credential IS NULL;
