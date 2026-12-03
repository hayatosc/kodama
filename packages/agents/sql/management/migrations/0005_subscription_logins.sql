-- One row per ChatGPT login being finished: who holds its single-use authorization code (each
-- claim has its own claim_id, so a holder that was taken over changes nothing), and, once
-- exchanged, the tokens sealed with a KEK-derived key until they are registered.
CREATE TABLE subscription_logins (
  request_id TEXT PRIMARY KEY NOT NULL,
  claim_id TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  sealed_credential TEXT,
  keep_until INTEGER NOT NULL
);
