SELECT
  request_id AS requestId,
  claim_id AS claimId,
  claimed_at AS claimedAt,
  exchange_started_at AS exchangeStartedAt,
  posted_at AS postedAt,
  abandoned_at AS abandonedAt,
  sealed_credential AS sealedCredential
FROM subscription_logins
WHERE request_id = :requestId;
