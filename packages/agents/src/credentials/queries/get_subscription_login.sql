SELECT
  request_id AS requestId,
  claim_id AS claimId,
  claimed_at AS claimedAt,
  sealed_credential AS sealedCredential
FROM subscription_logins
WHERE request_id = :requestId;
