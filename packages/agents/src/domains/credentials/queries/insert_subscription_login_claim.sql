INSERT INTO subscription_logins (request_id, claim_id, claimed_at, keep_until)
VALUES (:requestId, :claimId, :claimedAt, :keepUntil)
ON CONFLICT (request_id) DO UPDATE SET claim_id = excluded.claim_id, claimed_at = excluded.claimed_at
WHERE subscription_logins.sealed_credential IS NULL
  AND subscription_logins.exchange_started_at IS NULL
  AND subscription_logins.claimed_at <= :staleBefore::int
RETURNING request_id AS requestId;
