INSERT INTO subscription_logins (request_id, claimed_at, keep_until)
VALUES (:requestId, :claimedAt, :keepUntil)
ON CONFLICT (request_id) DO UPDATE SET claimed_at = excluded.claimed_at
WHERE subscription_logins.sealed_credential IS NULL
  AND subscription_logins.claimed_at <= :staleBefore::int
RETURNING request_id AS requestId;
