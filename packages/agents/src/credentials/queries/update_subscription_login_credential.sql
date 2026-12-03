UPDATE subscription_logins
SET sealed_credential = :sealedCredential
WHERE request_id = :requestId;
